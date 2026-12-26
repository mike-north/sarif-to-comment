/**
 * Merges the SARIF of several tools into one composite document (private
 * internal module; not yet exported from the package).
 *
 * Each source is one contributor: a check that analyzed the reviewed commit
 * and produced a SARIF log. Its runs are copied unchanged into the composite,
 * so results keep referring to their own run's rules by index, except that:
 *   - external property files are inlined, so no consumer has to resolve them;
 *   - a run without `automationDetails.id` takes the one its source names;
 *   - a run that names no commit takes the reviewed one the caller names.
 *
 * GitHub code scanning refuses a file with two runs of one tool and category,
 * and reads the category as the part of the id before its last "/". Ending
 * every id in "/" makes the whole id the category, so convention 1 is
 * GitHub's rule too.
 *
 * Two kinds of trouble are kept apart:
 *   - A contributor that produced nothing usable DEGRADES the composite. The
 *     rest is still merged, and the gap is recorded in the SARIF itself, as a
 *     run whose invocation failed and which has no `results`.
 *   - A run that breaks a convention BLOCKS the merge, because no choice of
 *     what to drop would be faithful. The conventions:
 *       1. no two runs share a tool name and `automationDetails.id`;
 *       2. that id is present, ends in "/" and holds no generated UUID (a
 *          random id would let a true duplicate pass);
 *       3. every run is of the same, full reviewed commit;
 *       4. `properties.sarifToComment` metadata is well formed.
 *
 * Whether every expected contributor reported is in `completeness`; turning
 * that into a check result is the caller's.
 *
 * It performs no I/O: the caller reads the files, external ones included.
 */

import { listItem } from './presentation/markdown.cjs';
import type { DiagnosticSeverity, IDiagnostic, ISarifLog, ISarifSourceBinding } from './public-types.cjs';
import { COMMIT_PATTERN, captureJson, isSuggestionGroupName, validateSarif } from './sarif-common.cjs';
import type { IJsonObject, JsonValue } from './sarif-common.cjs';

/** One contributor's SARIF, or why there is none. */
export interface IUnifySource {
  /** The contributor's name, unique among the sources, such as the check's name. */
  readonly name: string;
  /** The parsed SARIF log. Leave it out when the contributor produced none. */
  readonly sarif?: unknown;
  /** Why `sarif` is absent, such as a read error. */
  readonly failure?: string;
  /** The `automationDetails.id` for runs that have none. A run's own id is never replaced. */
  readonly automationId?: string;
  /** Parsed external property files, keyed by the `location.uri` that refers to each. */
  readonly externalFiles?: Readonly<Record<string, unknown>>;
}

/** Options of {@link unifySarif}. */
export interface IUnifyOptions {
  /** Names of the contributors that must report for the composite to be complete. */
  readonly expected?: readonly string[];
  /** The reviewed commit. When given, a run that names another is refused, and a run that names none takes it. */
  readonly source?: ISarifSourceBinding;
}

/**
 * How much of the review the composite holds: `complete`; `caveated`, when
 * every contributor reported but a tool said its own analysis had trouble; or
 * `incomplete`, when a contributor produced nothing usable.
 */
export type Completeness = 'complete' | 'caveated' | 'incomplete';

/** What became of one contributor. */
export interface IContributor {
  readonly name: string;
  readonly status: 'reported' | 'caveated' | 'missing';
}

/** The outcome of {@link unifySarif}. */
export type UnifyOutcome =
  | {
    readonly status: 'unified';
    readonly sarif: ISarifLog;
    readonly completeness: Completeness;
    readonly contributors: readonly IContributor[];
    readonly markdown: string;
    readonly diagnostics: readonly IDiagnostic[];
  }
  | { readonly status: 'blocked'; readonly markdown: string; readonly diagnostics: readonly IDiagnostic[] };

/**
 * The diagnostics of this module. They belong in src/diagnostic-catalog.cts
 * and docs/diagnostics.md once the operation is public.
 */
const DIAGNOSTICS = {
  'unify-duplicate-run': { severity: 'error', title: 'Two runs have the same tool and automation id' },
  'unify-automation-id-missing': { severity: 'error', title: 'A run has no automation id' },
  'unify-automation-id-unterminated': { severity: 'error', title: 'A run\'s automation id does not end in "/"' },
  'unify-automation-id-generated': { severity: 'error', title: 'A run has a generated automation id' },
  'unify-commit-missing': { severity: 'error', title: 'A run does not name its reviewed commit' },
  'unify-commit-mismatch': { severity: 'error', title: 'The runs are not all of one commit' },
  'unify-metadata-invalid': { severity: 'error', title: 'The sarifToComment metadata is not valid' },
  'unify-nothing-to-merge': { severity: 'error', title: 'There is nothing to merge' },
  'unify-contributor-missing': { severity: 'warning', title: 'A contributor produced no usable SARIF' },
  'unify-contributor-caveated': { severity: 'warning', title: 'A tool reported trouble with its own analysis' },
  'unify-log-properties-dropped': { severity: 'note', title: 'Document-level properties were not merged' },
} as const satisfies Readonly<Record<string, { readonly severity: DiagnosticSeverity; readonly title: string }>>;

type UnifyCode = keyof typeof DIAGNOSTICS;

/** A diagnostic about one contributor, or about the whole composite when `subject` is absent. */
function diagnose(code: UnifyCode, message: string, subject?: string, pointer?: string): IDiagnostic {
  return {
    severity: DIAGNOSTICS[code].severity,
    code,
    title: DIAGNOSTICS[code].title,
    message,
    ...(pointer === undefined ? {} : { location: { pointer } }),
    ...(subject === undefined ? {} : { subject }),
  };
}

// ---------------------------------------------------------------------------
// Reading captured JSON

function isList(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isObject(value: JsonValue | undefined): value is IJsonObject {
  return typeof value === 'object' && value !== null && !isList(value);
}

/** The objects of a list-valued property; none when it is absent. */
function objects(value: JsonValue | undefined): readonly IJsonObject[] {
  return isList(value) ? value.filter(isObject) : [];
}

/** A nested value, or undefined where the path ends early. */
function at(value: JsonValue | undefined, ...keys: readonly string[]): JsonValue | undefined {
  let current = value;
  for (const key of keys) current = isObject(current) && Object.hasOwn(current, key) ? current[key] : undefined;
  return current;
}

/** A nested string that is not empty, or undefined. */
function textAt(value: JsonValue | undefined, ...keys: readonly string[]): string | undefined {
  const found = at(value, ...keys);
  return typeof found === 'string' && found !== '' ? found : undefined;
}

// ---------------------------------------------------------------------------
// External properties (SARIF 3.14.2, 3.15, 4)

/** Run properties that are lists; several files contribute to one in reference order. */
const EXTERNAL_LISTS = [
  'addresses', 'artifacts', 'graphs', 'invocations', 'logicalLocations', 'policies', 'results', 'taxonomies',
  'threadFlowLocations', 'translations', 'webRequests', 'webResponses',
] as const;

/** Why a contributor's document could not be used. */
interface IUnusable {
  readonly unusable: string;
}

/** The `key` property of the external property file `reference` names. */
function externalValue(reference: JsonValue, key: string, log: IJsonObject, files: IJsonObject): JsonValue | IUnusable {
  const uri = textAt(reference, 'location', 'uri');
  const guid = textAt(reference, 'guid')?.toLowerCase();
  const label = uri ?? guid ?? 'without a location';
  const file = uri === undefined
    ? objects(log['inlineExternalProperties']).find((entry) => guid !== undefined && textAt(entry, 'guid')?.toLowerCase() === guid)
    : at(files, uri);
  if (!isObject(file)) return { unusable: `The external property file ${label} was not supplied.` };
  const actual = textAt(file, 'guid')?.toLowerCase();
  if (guid !== undefined && actual !== undefined && actual !== guid) {
    return { unusable: `The external property file ${label} has GUID ${actual}, but the run refers to ${guid}.` };
  }
  return at(file, key) ?? { unusable: `The external property file ${label} has no ${key}.` };
}

function isUnusable(value: JsonValue | readonly JsonValue[] | IJsonObject | IUnusable): value is IUnusable {
  return typeof value === 'object' && value !== null && 'unusable' in value;
}

/** `run` with everything its external property files hold in place, and no references left. */
function inlineExternalProperties(run: IJsonObject, log: IJsonObject, files: IJsonObject): IJsonObject | IUnusable {
  const { externalPropertyFileReferences: references, ...rest } = run;
  if (!isObject(references)) return run;
  const inlined: Record<string, JsonValue> = { ...rest };

  /** The concatenated items of a list property, or null when it is not external. */
  const listOf = (key: string, inline: JsonValue | undefined): readonly JsonValue[] | IUnusable | null => {
    const referenced = references[key];
    if (!isList(referenced) || referenced.length === 0) return null;
    // Indices into the property are ambiguous when it is both inline and external.
    if (isList(inline) && inline.length > 0) return { unusable: `The run holds ${key} both inline and in external files.` };
    const items: JsonValue[] = [];
    for (const reference of referenced) {
      const value = externalValue(reference, key, log, files);
      if (isUnusable(value)) return value;
      if (!isList(value)) return { unusable: `An external property file's ${key} is not a list.` };
      items.push(...value);
    }
    return items;
  };
  /** An object property merged over its inline part, or null when it is not external. */
  const objectOf = (key: string, inline: JsonValue | undefined): IJsonObject | IUnusable | null => {
    const reference = references[key];
    if (reference === undefined) return null;
    const value = externalValue(reference, key, log, files);
    if (isUnusable(value)) return value;
    if (!isObject(value)) return { unusable: `An external property file's ${key} is not an object.` };
    return { ...(isObject(inline) ? inline : {}), ...value };
  };

  for (const key of EXTERNAL_LISTS) {
    const items = listOf(key, run[key]);
    if (items === null) continue;
    if (isUnusable(items)) return items;
    inlined[key] = items;
  }
  for (const [key, target] of [['conversion', 'conversion'], ['externalizedProperties', 'properties']] as const) {
    const value = objectOf(key, run[target]);
    if (value === null) continue;
    if (isUnusable(value)) return value;
    inlined[target] = value;
  }
  const driver = objectOf('driver', at(run, 'tool', 'driver'));
  if (driver !== null && isUnusable(driver)) return driver;
  const extensions = listOf('extensions', at(run, 'tool', 'extensions'));
  if (extensions !== null && isUnusable(extensions)) return extensions;
  if (driver !== null || extensions !== null) {
    const tool = run['tool'];
    inlined['tool'] = {
      ...(isObject(tool) ? tool : {}),
      ...(driver === null ? {} : { driver }),
      ...(extensions === null ? {} : { extensions }),
    };
  }
  return inlined;
}

// ---------------------------------------------------------------------------
// Contributions

/** A run of the composite and where it came from. */
interface IPlacedRun {
  readonly contributor: string;
  /** JSON Pointer of the run in the contributor's own document. */
  readonly pointer: string;
  readonly run: IJsonObject;
}

/** The commits a run says it analyzed. */
function commitsOf(run: IJsonObject): string[] {
  return objects(run['versionControlProvenance']).flatMap((entry) => textAt(entry, 'revisionId') ?? []);
}

/** The provenance entry that names the reviewed commit. */
function provenanceEntry({ owner, repo, commit }: ISarifSourceBinding): IJsonObject {
  return { repositoryUri: `https://github.com/${owner}/${repo}`, revisionId: commit };
}

/** The runs a source contributes, or why it contributes none. */
function readSource(source: IUnifySource, binding: ISarifSourceBinding | undefined, diagnostics: IDiagnostic[]): readonly IPlacedRun[] | IUnusable {
  if (source.sarif === undefined) return { unusable: source.failure ?? 'It produced no SARIF.' };
  const log = captureJson(source.sarif, `sources[${JSON.stringify(source.name)}].sarif`);
  const invalid = validateSarif(log);
  if (invalid !== null || !isObject(log)) {
    const first = invalid?.problems[0]?.message ?? 'The document is not an object.';
    return { unusable: `Its document is not valid SARIF 2.1.0. ${first}` };
  }
  const captured = captureJson(source.externalFiles ?? {}, `sources[${JSON.stringify(source.name)}].externalFiles`);
  const files = isObject(captured) ? captured : {};
  const runs: IJsonObject[] = [];
  for (const original of objects(log['runs'])) {
    const run = inlineExternalProperties(original, log, files);
    if (isUnusable(run)) return run;
    const needsId = source.automationId !== undefined && textAt(run, 'automationDetails', 'id') === undefined;
    const details = run['automationDetails'];
    runs.push({
      ...run,
      ...(needsId ? { automationDetails: { ...(isObject(details) ? details : {}), id: source.automationId } } : {}),
      ...(binding !== undefined && commitsOf(run).length === 0
        ? { versionControlProvenance: [...objects(run['versionControlProvenance']), provenanceEntry(binding)] } : {}),
    });
  }
  if (runs.length === 0) return { unusable: 'Its document has no runs.' };
  // External files are only checked here, once their content is in place.
  const inlinedProblem = validateSarif({ version: '2.1.0', runs })?.problems[0]?.message;
  if (inlinedProblem !== undefined) return { unusable: `Its external property files do not form valid SARIF 2.1.0. ${inlinedProblem}` };
  if (log['properties'] !== undefined) {
    diagnostics.push(diagnose('unify-log-properties-dropped',
      `The document-level \`properties\` of ${source.name} are not part of the composite.`, source.name, '/properties'));
  }
  return runs.map((run, index) => ({ contributor: source.name, pointer: `/runs/${String(index)}`, run }));
}

/** Whether a run's tool reported a failure or a notification above `note` about its own execution. */
function isCaveated(run: IJsonObject): boolean {
  return objects(run['invocations']).some((invocation) => invocation['executionSuccessful'] === false
    || ['toolExecutionNotifications', 'toolConfigurationNotifications'].some((key) => objects(invocation[key])
      // SARIF 3.58.6: an absent level is "warning".
      .some(({ level }) => level === undefined || level === 'warning' || level === 'error')));
}

/** The run that records, in the SARIF itself, that a contributor produced nothing usable. */
function missingRun(name: string, reason: string, provenance: IJsonObject): IJsonObject {
  return {
    tool: { driver: { name } },
    automationDetails: { id: `${name}/not-produced/` },
    versionControlProvenance: [provenance],
    invocations: [{ executionSuccessful: false, toolExecutionNotifications: [{ level: 'error', message: { text: reason } }] }],
  };
}

// ---------------------------------------------------------------------------
// Conventions

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Groups `values` by key, in order of first appearance. */
function groupBy<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return groups;
}

/** `eslint (/runs/0), tsc (/runs/1)`: runs as a message names them. */
function runNames(runs: readonly IPlacedRun[]): string {
  return runs.map(({ contributor, pointer }) => `${contributor} (${pointer})`).join(', ');
}

/**
 * Convention 2, then convention 1 among the runs that have an id.
 *
 * @see https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning
 */
function checkIdentity(placed: readonly IPlacedRun[], diagnostics: IDiagnostic[]): void {
  const identified: (IPlacedRun & { readonly id: string })[] = [];
  for (const entry of placed) {
    const id = textAt(entry.run, 'automationDetails', 'id');
    if (id === undefined) {
      diagnostics.push(diagnose('unify-automation-id-missing',
        'The run has no `automationDetails.id`. Set one that says what it analyzed, such as `eslint/app/`.', entry.contributor, entry.pointer));
      continue;
    }
    if (UUID.test(id)) {
      diagnostics.push(diagnose('unify-automation-id-generated',
        `The run's \`automationDetails.id\` \`${id}\` contains a UUID, so it would hide a duplicate run. Derive it from what the run analyzed.`,
        entry.contributor, `${entry.pointer}/automationDetails/id`));
    }
    if (!id.endsWith('/')) {
      diagnostics.push(diagnose('unify-automation-id-unterminated',
        `The run's \`automationDetails.id\` \`${id}\` must end in \`/\`. GitHub reads only the part before the last \`/\` as the category.`,
        entry.contributor, `${entry.pointer}/automationDetails/id`));
    }
    identified.push({ ...entry, id });
  }
  const toolName = (run: IJsonObject): string => textAt(run, 'tool', 'driver', 'name') ?? '';
  for (const group of groupBy(identified, ({ run, id }) => JSON.stringify([toolName(run), id])).values()) {
    if (group.length < 2) continue;
    diagnostics.push(diagnose('unify-duplicate-run',
      `These runs have the same tool and \`automationDetails.id\` \`${String(group[0]?.id)}\`: ${runNames(group)}.`));
  }
}

/** Convention 3. */
function checkCommit(placed: readonly IPlacedRun[], source: ISarifSourceBinding | undefined, diagnostics: IDiagnostic[]): void {
  const pinned: { readonly entry: IPlacedRun; readonly commit: string }[] = [];
  for (const entry of placed) {
    const commits = commitsOf(entry.run);
    if (commits.length === 0 || !commits.every((commit) => COMMIT_PATTERN.test(commit))) {
      diagnostics.push(diagnose('unify-commit-missing',
        'The run needs a `versionControlProvenance` entry whose `revisionId` is the full 40-character commit it analyzed.',
        entry.contributor, entry.pointer));
      continue;
    }
    for (const commit of commits) pinned.push({ entry, commit });
  }
  const byCommit = groupBy(pinned, ({ commit }) => commit);
  const others = [...byCommit.keys()].filter((commit) => commit !== source?.commit);
  if (others.length <= (source === undefined ? 1 : 0)) return;
  const found = [...byCommit].map(([commit, runs]) => `\`${commit}\` in ${runNames(runs.map(({ entry }) => entry))}`).join('; ');
  diagnostics.push(diagnose('unify-commit-mismatch',
    `${source === undefined ? 'A review has one commit' : `The reviewed commit is \`${source.commit}\``}, but the runs name ${found}.`));
}

/** Convention 4: only the members this package defines are checked; others pass through. */
function checkMetadata({ contributor, pointer, run }: IPlacedRun, diagnostics: IDiagnostic[]): void {
  const check = (owner: IJsonObject, where: string, member: string, valid: (value: JsonValue) => boolean, rule: string): void => {
    const metadata = at(owner, 'properties', 'sarifToComment');
    if (metadata === undefined) return;
    const place = `${where}/properties/sarifToComment`;
    if (!isObject(metadata)) {
      diagnostics.push(diagnose('unify-metadata-invalid', '`properties.sarifToComment` must be an object.', contributor, place));
      return;
    }
    const value = at(metadata, member);
    if (value !== undefined && !valid(value)) {
      diagnostics.push(diagnose('unify-metadata-invalid', `\`${member}\` must be ${rule}.`, contributor, `${place}/${member}`));
    }
  };
  check(run, pointer, 'localCommand', (value) => typeof value === 'string' && value.trim() !== '', 'a command that is not blank');
  objects(run['results']).forEach((result, index) => {
    check(result, `${pointer}/results/${String(index)}`, 'suggestionGroup', isSuggestionGroupName, 'a valid suggestion group name');
  });
}

// ---------------------------------------------------------------------------
// The operation

/** The provenance a missing contributor's run records: the caller's, or that of the first run. */
function provenanceOf(source: ISarifSourceBinding | undefined, placed: readonly IPlacedRun[]): IJsonObject | undefined {
  if (source !== undefined) return provenanceEntry(source);
  for (const { run } of placed) {
    for (const entry of objects(run['versionControlProvenance'])) {
      const repositoryUri = textAt(entry, 'repositoryUri');
      const revisionId = textAt(entry, 'revisionId');
      if (repositoryUri !== undefined && revisionId !== undefined) return { repositoryUri, revisionId };
    }
  }
  return undefined;
}

const HEADINGS: Readonly<Record<Completeness | 'blocked', string>> = {
  complete: '**Merged:** every contributor reported.',
  caveated: '**Merged with caveats:** a tool reported trouble with its own analysis.',
  incomplete: '**Merged, but incomplete:** a contributor produced nothing usable.',
  blocked: '**Not merged:** the runs cannot be combined faithfully.',
};

function explain(heading: string, diagnostics: readonly IDiagnostic[]): string {
  if (diagnostics.length === 0) return heading;
  return `${heading}\n\n${diagnostics.map(({ subject, message }) => listItem(subject === undefined ? message : `${subject}: ${message}`)).join('\n')}`;
}

/** Errors, then warnings, then notes, each in the order found. */
function ordered(diagnostics: readonly IDiagnostic[]): IDiagnostic[] {
  return (['error', 'warning', 'note'] as const).flatMap((severity) => diagnostics.filter((d) => d.severity === severity));
}

/**
 * Merges `sources` into one SARIF document (see the module documentation).
 * Runs keep the order of the sources; the runs that record missing
 * contributors come last. The composite's
 * `properties.sarifToComment.composition` holds `completeness` and
 * `contributors`, so a reader of the file alone can tell what is missing.
 *
 * @throws TypeError when two sources have one name, a name is blank, or a
 * value is not plain JSON.
 */
export function unifySarif(sources: readonly IUnifySource[], options: IUnifyOptions = {}): UnifyOutcome {
  const { expected = [], source: binding } = options;
  const names = sources.map(({ name }) => name);
  if ([...names, ...expected].some((name) => name.trim() === '')) throw new TypeError('Invalid input: a contributor name is blank');
  if (new Set(names).size !== names.length) throw new TypeError('Invalid input: two sources have the same name');

  const diagnostics: IDiagnostic[] = [];
  const placed: IPlacedRun[] = [];
  const contributors: IContributor[] = [];
  const missing: { readonly name: string; readonly reason: string }[] = [];
  const miss = (name: string, reason: string): void => {
    missing.push({ name, reason });
    contributors.push({ name, status: 'missing' });
    diagnostics.push(diagnose('unify-contributor-missing', reason, name));
  };

  for (const source of sources) {
    const runs = readSource(source, binding, diagnostics);
    if ('unusable' in runs) {
      miss(source.name, runs.unusable);
      continue;
    }
    placed.push(...runs);
    const caveated = runs.filter(({ run }) => isCaveated(run));
    contributors.push({ name: source.name, status: caveated.length === 0 ? 'reported' : 'caveated' });
    for (const { pointer } of caveated) {
      diagnostics.push(diagnose('unify-contributor-caveated',
        'The run\'s invocation failed, or carries a warning or error notification, so its findings may be incomplete.', source.name, pointer));
    }
  }
  for (const name of new Set(expected)) {
    if (!names.includes(name)) miss(name, 'It was expected, but no SARIF was found for it.');
  }

  checkIdentity(placed, diagnostics);
  checkCommit(placed, binding, diagnostics);
  for (const entry of placed) checkMetadata(entry, diagnostics);

  const provenance = provenanceOf(binding, placed);
  if (contributors.length === 0 || (placed.length === 0 && provenance === undefined)) {
    diagnostics.push(diagnose('unify-nothing-to-merge', 'No contributor produced a usable run, and the reviewed commit is not known.'));
  }
  const reported = ordered(diagnostics);
  if (provenance === undefined || reported.some(({ severity }) => severity === 'error')) {
    return { status: 'blocked', markdown: explain(HEADINGS.blocked, reported), diagnostics: reported };
  }

  const completeness: Completeness = missing.length > 0 ? 'incomplete'
    : contributors.some(({ status }) => status === 'caveated') ? 'caveated' : 'complete';
  const sarif: ISarifLog = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [...placed.map(({ run }) => run), ...missing.map(({ name, reason }) => missingRun(name, reason, provenance))],
    properties: { sarifToComment: { composition: { completeness, contributors: contributors.map((entry) => ({ ...entry })) } } },
  };
  return { status: 'unified', sarif, completeness, contributors, markdown: explain(HEADINGS[completeness], reported), diagnostics: reported };
}
