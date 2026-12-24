// Las fechas conservan el texto original y los tags de INDI/FAM que no se
// interpretan van a `extra`. Los registros NOTE, SOUR y REPO no se importan.

export type Sex = 'M' | 'F' | 'U';

export type DateQualifier = 'exact' | 'about' | 'before' | 'after' | 'between' | 'or';

export interface ParsedDate {
  /** Texto tal como lo escribió el usuario. Es la fuente de verdad. */
  text: string;
  /** false si no pudimos interpretarla; aparece en "fechas por revisar". */
  ok: boolean;
  qualifier: DateQualifier;
  year?: number;
  month?: number;
  day?: number;
  /** Segundo extremo para 'between' / 'or'. */
  year2?: number;
  month2?: number;
  day2?: number;
  /** yyyymmdd para ordenar (mes/día desconocidos = 00). null si no se pudo. */
  sort: number | null;
}

export interface LifeEvent {
  type: string;
  date?: ParsedDate;
  place?: string;
  cause?: string;
  note?: string;
  extra?: RawNode[];
}

export interface MediaLink {
  file: string;
  title?: string;
  format?: string;
  note?: string;
  primary?: boolean;
  extra?: RawNode[];
  /** Objeto en el bucket privado de fotos, si ya se subió. No va al GEDCOM. */
  storagePath?: string;
}

export interface ParentLink {
  familyId: string;
  pedigree?: 'birth' | 'adopted' | 'foster' | 'sealing' | (string & {});
  primary?: boolean;
}

export interface Person {
  /** Id estable: el _UID de PAF si existe; si no, uno generado. */
  id: string;
  /** Record ID Number de PAF (I123 → 123). Visible al usuario, como en PAF. */
  rin: number;
  sex: Sex;
  givenNames: string;
  /** Apellido paterno (GEDCOM SURN). */
  surname: string;
  /** Apellido materno. PAF lo guardaba en NSFX (sufijo). */
  surname2: string;
  /** Sufijo real (Jr., H.) cuando NSFX no era un apellido. */
  suffix: string;
  /** Título / prefijo: Capitán, Fray, Doctor… (GEDCOM NPFX) */
  title: string;
  nickname: string;
  /** Otros nombres: _AKA, _MARNM… */
  altNames: { type: string; value: string }[];
  events: LifeEvent[];
  notes: string;
  media: MediaLink[];
  parents: ParentLink[];
  spouseFamilies: string[];
  changedAt?: string;
  extra?: RawNode[];
}

export const blankPerson = (id: string, rin: number): Person => ({
  id,
  rin,
  sex: 'U',
  givenNames: '',
  surname: '',
  surname2: '',
  suffix: '',
  title: '',
  nickname: '',
  altNames: [],
  events: [],
  notes: '',
  media: [],
  parents: [],
  spouseFamilies: [],
});

export interface Family {
  id: string;
  /** Marriage Record ID Number (F1934 → 1934). */
  mrin: number;
  husbandId?: string;
  wifeId?: string;
  childIds: string[];
  events: LifeEvent[];
  notes: string;
  changedAt?: string;
  extra?: RawNode[];
}

/** Nodo GEDCOM sin interpretar, para preservar datos desconocidos. */
export interface RawNode {
  tag: string;
  value: string;
  xref?: string;
  children: RawNode[];
}

export interface ImportWarning {
  kind: 'bad-line' | 'unparsed-date' | 'missing-ref' | 'duplicate-uid' | 'unknown-record';
  message: string;
  line?: number;
  personId?: string;
  familyId?: string;
}

export interface TreeData {
  people: Map<string, Person>;
  families: Map<string, Family>;
  warnings: ImportWarning[];
  /** Tags preservados en `extra`, con su conteo, para el informe de importación. */
  preservedTags: Map<string, number>;
}
