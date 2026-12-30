/**
 * @fileoverview Crossref domain types derived from the Crossref REST API response shapes.
 * All fields are optional unless Crossref guarantees their presence on every record type.
 * @module services/crossref/types
 */

/**
 * An identifier Crossref carries for an organization, beside a name or instead of one.
 * `id-type` is `ROR` on an organization the publisher asserted by identifier, `DOI` on a funder
 * matched to a Funder Registry entry, and `ISNI` on the registry's other identifier scheme.
 */
export type CrossrefOrganizationId = {
  id: string;
  'id-type'?: string;
  'asserted-by'?: string;
};

/**
 * An institutional affiliation on an author. Crossref guarantees no field on one: an
 * organization the publisher asserted by ROR carries `id` and no `name`.
 */
export type CrossrefAffiliation = {
  name?: string;
  id?: CrossrefOrganizationId[];
};

/**
 * An institution a work record names: the awarding institution of a thesis, the server a preprint
 * was posted to, the laboratories behind a report. Crossref's schema marks `name` required, but an
 * institution asserted by identifier carries `id` and no `name`, as an affiliation does.
 */
export type CrossrefInstitution = CrossrefAffiliation & {
  place?: string[];
  department?: string[];
  acronym?: string[];
};

/**
 * One role a person holds on a work: a code from Crossref's own vocabulary (`author`, `reviewer`,
 * `corresponding-author`) or from CRediT (`formal-analysis`).
 */
export type CrossrefContributorRole = { role?: string | null; vocabulary?: string };

/** One entry of a work's `author`, `editor`, `translator`, `contributor`, or `chair` list. */
export type CrossrefAuthor = {
  given?: string;
  family?: string;
  /** `Jr.`, `III`, and the like, which `family` leaves out. */
  suffix?: string;
  name?: string;
  ORCID?: string;
  affiliation?: CrossrefAffiliation[];
  /** The code naming the list the entry sits in, then any others. A placeholder entry holds `[null]`. */
  role?: (CrossrefContributorRole | null)[];
  sequence?: string;
};

/**
 * A funding assertion on a Crossref work. `name` is absent on an assertion the publisher made by
 * identifier rather than by name, where the `id` array carries the organization's ROR and is the
 * only identity the assertion has.
 */
export type CrossrefFunder = {
  name?: string;
  DOI?: string;
  id?: CrossrefOrganizationId[];
  award?: string[];
  'doi-asserted-by'?: string;
};

/** A license entry on a Crossref work. */
export type CrossrefLicense = {
  URL: string;
  'content-version'?: string;
  'delay-in-days'?: number;
  start?: { 'date-time'?: string };
};

/** A full-text link registered on a Crossref work. */
export type CrossrefLink = {
  URL: string;
  'content-type'?: string;
  'content-version'?: string;
  'intended-application'?: string;
};

/**
 * A date part array from Crossref (year, optional month, optional day). A component Crossref does
 * not know is deposited as `null` in place of the number, so the tuple is `Array<number | null>`
 * rather than `Array<number>` — a record with no registered year arrives as `[[null]]`.
 */
export type CrossrefDateParts = {
  'date-parts'?: Array<Array<number | null>>;
  'date-time'?: string;
  timestamp?: number;
};

/**
 * One link between a work and a post-publication update notice, as carried in `updated-by` (on
 * the updated work, naming the notice) and `update-to` (on the notice, naming the updated work).
 * `DOI` is the record's own DOI when the update was made in place. `source` is `publisher` or
 * `retraction-watch`; only a `retraction-watch` entry carries `record-id`. `label` restates
 * `type` in title case.
 */
export type CrossrefUpdate = {
  DOI: string;
  type: string;
  label?: string;
  source: string;
  'record-id'?: string;
  updated?: CrossrefDateParts;
};

/**
 * One related identifier under a `relation` key. `asserted-by` is `subject` when this record's
 * depositor made the assertion and `object` when the related record's depositor did, Crossref
 * showing the inverse relation here.
 */
export type CrossrefRelation = {
  id: string;
  'id-type': string;
  'asserted-by': string;
};

/** A single reference entry from a Crossref work's reference list. */
export type CrossrefReference = {
  key?: string;
  unstructured?: string;
  DOI?: string;
  'doi-asserted-by'?: string;
  author?: string;
  year?: string;
  'journal-title'?: string;
  'article-title'?: string;
  /** The title of a cited book or proceedings volume. */
  'volume-title'?: string;
  'series-title'?: string;
  volume?: string;
  issue?: string;
  'first-page'?: string;
  edition?: string;
  /** Deposited as a URI, `https://id.crossref.org/issn/0165-1633`, not a bare ISSN. */
  ISSN?: string;
};

/**
 * The conference or meeting a proceedings record was presented at. Crossref's schema marks `name`
 * required, but no field is relied on. Records also deposit `number`, `sponsor`, and `theme`,
 * which nothing reads and so are not typed here.
 */
export type CrossrefEvent = {
  name?: string;
  acronym?: string;
  location?: string;
  start?: CrossrefDateParts;
  end?: CrossrefDateParts;
};

/**
 * One clinical trial registration a work names. Crossref lowercases the number (`nct04861831`);
 * `registry` is the registry's DOI and `type` the trial stage the work reports on (`preResults`,
 * `results`, `postResults`), deposited on few entries.
 */
export type CrossrefClinicalTrialNumber = {
  'clinical-trial-number': string;
  registry?: string;
  type?: string;
};

/**
 * One Crossmark assertion a publisher attaches to a work: a dated article-history step, an ethics
 * or competing-interest statement, peer-review details, boilerplate. `name` is a machine code and
 * `value` free text, absent on an entry that only heads its group. `order` restarts in every
 * group and repeats within one, so the array order is the sequence.
 */
export type CrossrefAssertion = {
  name: string;
  value?: string;
  label?: string;
  order?: number;
  group?: { name?: string; label?: string };
  URL?: string;
  explanation?: { URL?: string };
};

/**
 * An amount a grant deposits for a project or for one of its funding entries. `currency` is
 * `null` on some project amounts and `percentage` on many funding amounts; `amount` is a number on
 * every one, `0` included.
 */
export type CrossrefAwardAmount = {
  amount: number;
  currency?: string | null;
  percentage?: number | null;
};

/**
 * A person a grant project names as lead, co-lead, or investigator. Crossref guarantees no name:
 * an entry can be `{"affiliation": []}` and nothing else. `alternate-name` is an array on every
 * deposit sampled, though Crossref's schema types it as a string.
 */
export type CrossrefInvestigator = {
  given?: string;
  family?: string;
  name?: string;
  ORCID?: string;
  'alternate-name'?: string[];
  affiliation?: Array<CrossrefAffiliation & { country?: string }>;
  'role-start'?: CrossrefDateParts;
  'role-end'?: CrossrefDateParts;
};

/**
 * One funding source of a grant project. The funder's Funder Registry DOI and its ROR both sit in
 * `funder.id`, told apart by `id-type`; a funder deposited by ROR carries no `name`.
 */
export type CrossrefProjectFunding = {
  type: string;
  scheme?: string;
  'award-amount'?: CrossrefAwardAmount;
  funder: { name?: string; id?: CrossrefOrganizationId[] };
};

/**
 * One project a grant funds. Crossref's schema allows several per grant; every grant sampled
 * deposits one. Its dates are date-parts objects, though the schema types them as arrays.
 */
export type CrossrefProject = {
  'project-title'?: Array<{ title: string; language?: string }>;
  'project-description'?: Array<{ description: string; language?: string }>;
  'lead-investigator'?: CrossrefInvestigator[];
  'co-lead-investigator'?: CrossrefInvestigator[];
  investigator?: CrossrefInvestigator[];
  'award-amount'?: CrossrefAwardAmount;
  'award-start'?: CrossrefDateParts;
  'award-end'?: CrossrefDateParts;
  'award-planned-start'?: CrossrefDateParts;
  'award-planned-end'?: CrossrefDateParts;
  funding?: CrossrefProjectFunding[];
};

/** The review details a peer-review record deposits, every one a string. */
export type CrossrefReview = {
  stage?: string;
  type?: string;
  'running-number'?: string;
  'revision-round'?: string;
  recommendation?: string;
  'competing-interest-statement'?: string;
  language?: string;
};

/** Raw upstream work shape from the Crossref REST API. All optional except DOI; type can be null. */
export type RawCrossrefWork = {
  DOI: string;
  /** Retired DOIs Crossref has aliased to this prime DOI. Deposited on prime records only. */
  aliases?: string[];
  type: string | null;
  title?: string[];
  'short-title'?: string[];
  subtitle?: string[];
  /** The title as first published, beside a translated `title` or a blank one; it often repeats `title`. */
  'original-title'?: string[];
  author?: CrossrefAuthor[];
  editor?: CrossrefAuthor[];
  translator?: CrossrefAuthor[];
  /** Everyone whose role has no list of its own: the reviewer of a peer review, the readers of a thesis. */
  contributor?: CrossrefAuthor[];
  /** The chairs of a thesis. */
  chair?: CrossrefAuthor[];
  abstract?: string;
  /** What a dataset, database, or component is, where an article deposits an abstract. */
  description?: string;
  /** Deposited on posted content: which version of the work the record is (`"2"`, `"v1"`). */
  version?: { version?: string; language?: string };
  /** The organization or committee behind a standard, apart from its `publisher`. */
  'standards-body'?: { name?: string; acronym?: string };
  'is-referenced-by-count'?: number;
  'references-count'?: number;
  'container-title'?: string[];
  'short-container-title'?: string[];
  ISSN?: string[];
  ISBN?: string[];
  /** Citation locators within the container, deposited as strings (`"585"`, `"357-362"`). */
  volume?: string;
  issue?: string;
  page?: string;
  /** Deposited by journals that number articles instead of paging them. */
  'article-number'?: string;
  publisher?: string;
  'publisher-location'?: string;
  /** Free text as deposited: `"2"`, `"0"`, `"PRIMERA EDICIÓN"`. */
  'edition-number'?: string;
  member?: string;
  prefix?: string;
  published?: CrossrefDateParts;
  'published-print'?: CrossrefDateParts;
  'published-online'?: CrossrefDateParts;
  deposited?: CrossrefDateParts;
  indexed?: CrossrefDateParts;
  created?: CrossrefDateParts;
  updated?: CrossrefDateParts;
  issued?: CrossrefDateParts;
  /**
   * The date a dissertation or standard was approved — on most of them the only date deposited,
   * beside an `issued` of `[[null]]`. A report depositing one carries `published` too. Not a
   * publication date.
   */
  approved?: CrossrefDateParts;
  /** Deposited on proceedings records: proceedings articles, volumes, and series. */
  event?: CrossrefEvent;
  funder?: CrossrefFunder[];
  license?: CrossrefLicense[];
  link?: CrossrefLink[];
  reference?: CrossrefReference[];
  'updated-by'?: CrossrefUpdate[];
  'update-to'?: CrossrefUpdate[];
  /**
   * Related identifiers keyed by relation type (`is-preprint-of`, `has-version`, …), each key
   * holding an array. Deposited as `{}` on many records that relate to nothing.
   */
  relation?: Record<string, CrossrefRelation[]>;
  URL?: string;
  score?: number;
  language?: string;
  'content-domain'?: { domain?: string[]; 'crossmark-restriction'?: boolean };
  /** Read wherever deposited: theses, posted content, reports, and datasets all carry it. */
  institution?: CrossrefInstitution[];
  /** The degree a thesis was submitted for; Crossref allows several. */
  degree?: string[];
  /** The kind of posted content, e.g. `preprint`. */
  subtype?: string;
  /** The collection or subject a posted-content server files the work under. */
  'group-title'?: string;
  'clinical-trial-number'?: CrossrefClinicalTrialNumber[];
  assertion?: CrossrefAssertion[];
  /** A grant's award number. Grants deposit no `title`: their substance is `award` and `project`. */
  award?: string;
  /** A grant's award start at the record level; some funders deposit it only per project. */
  'award-start'?: CrossrefDateParts;
  project?: CrossrefProject[];
  /** Deposited on peer-review records. */
  review?: CrossrefReview;
};

/** Raw journal record from Crossref /journals endpoint. */
export type RawCrossrefJournal = {
  /** An entry is `null` on some journals, beside the ISSNs they have. */
  ISSN?: Array<string | null>;
  /** Each ISSN with its form, `null` where `ISSN` is. `type` is `null` on some entries; the list is empty, not absent, on a journal with no ISSN. */
  'issn-type'?: Array<{ value: string | null; type?: string | null }>;
  title?: string;
  publisher?: string;
  'last-status-check-time'?: number;
  counts?: {
    'total-dois'?: number;
    'current-dois'?: number;
    'backfile-dois'?: number;
  };
  breakdowns?: { 'dois-by-issued-year'?: Array<[number, number]> };
  coverage?: Record<string, number>;
  flags?: Record<string, boolean>;
  links?: Array<{ URL: string; 'content-type': string }>;
};

/** Raw funder record from Crossref /funders endpoint. */
export type RawCrossrefFunder = {
  id?: string;
  name?: string;
  'alt-names'?: string[];
  uri?: string;
  tokens?: string[];
  /** Free-text place, not always a country ("European Union"). Projected as the `country` output. */
  location?: string;
  /** Registry IDs this funder supersedes. Always present; empty when it supersedes none. */
  replaces?: string[];
  /** Registry IDs superseding this funder. Always present; empty unless the entry is deprecated. */
  'replaced-by'?: string[];
  /**
   * Works asserting this registry ID alone, less the `grant` records among them: a `funder` filter
   * on the ID returns this plus the grants. Carried by `/funders/{id}`; the name search omits it.
   */
  'work-count'?: number;
  /**
   * The `/funders/{id}/works` total — this funder and every descendant — less the `grant` records
   * it counts. Carried by `/funders/{id}`; the name search omits it.
   */
  'descendant-work-count'?: number;
  /**
   * Bare registry IDs of every funder below this one in the registry hierarchy, at every depth
   * (NIH's list includes the National Cancer Institute's own). Carried by `/funders/{id}`, empty
   * when there are none; the name search omits it.
   */
  descendants?: string[];
};

/** The works a member's per-type coverage is a share of. */
export type CoverageWindow = 'all' | 'current' | 'backfile';

/**
 * Raw member (publisher/organization) record from Crossref /members/{id}.
 * `coverage` is a flat map of `<category>-current` / `<category>-backfile` → 0–1 fraction;
 * `flags` is a flat map of `deposits`, `deposits-articles`, and `deposits-<category>-<window>` → boolean.
 */
export type RawCrossrefMember = {
  id: number;
  'primary-name'?: string;
  names?: string[];
  prefixes?: string[];
  prefix?: Array<{ name?: string; value?: string }>;
  counts?: {
    'current-dois'?: number;
    'backfile-dois'?: number;
    'total-dois'?: number;
  };
  'counts-type'?: {
    all?: Record<string, number>;
    current?: Record<string, number>;
    backfile?: Record<string, number>;
  };
  coverage?: Record<string, number>;
  /**
   * `coverage` split by window and then work type, its categories named without a window beside a
   * `last-status-check-time` timestamp. `all` covers every record of a type; the other two cover
   * works with an issued date, so a type that has none is in `all` alone.
   */
  'coverage-type'?: Partial<Record<CoverageWindow, Record<string, Record<string, number>>>>;
  flags?: Record<string, boolean>;
  location?: string;
  tokens?: string[];
  'last-status-check-time'?: number;
  breakdowns?: { 'dois-by-issued-year'?: Array<[number, number]> };
};

/** Raw prefix record from Crossref /prefixes/{prefix}. `member` and `prefix` are URIs, not bare values. */
export type RawCrossrefPrefix = {
  member?: string;
  name?: string;
  prefix?: string;
};

/** Crossref REST API message envelope for a list. */
export type CrossrefListMessage<T> = {
  status: string;
  'message-type': string;
  'message-version': string;
  message: {
    /**
     * Present when the request named `facet=`: each facet name mapped to
     * `{ "value-count": n, values: { "<value>": count } }`. Read only through the service's
     * facets schema, which checks that shape and keeps every upstream value a value.
     */
    facets?: unknown;
    'total-results': number;
    items: T[];
    'items-per-page': number;
    query?: {
      'start-index': number;
      'search-terms': string | null;
    };
    'next-cursor'?: string;
  };
};
