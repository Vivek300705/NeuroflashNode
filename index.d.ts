export interface Workspace {
  id: string;
  name?: string;
  [field: string]: any;
}

export interface Group {
  key: string;
  label: string;
  description: string;
  language?: string | null;
}

export interface Twin {
  id: string;
  name: string;
  language: string;
  active: boolean;
  staticGroupKey?: string | null;
  targetAudienceId?: string | null;
  title?: string | null;
  age?: number | null;
  gender?: string | null;
  location?: string | null;
  jobTitle?: string | null;
  shortBio?: string | null;
  selfDescription?: string | null;
  interestsAndPreferences?: string | null;
  uniqueTraits?: string | null;
  demographics?: Record<string, any> | null;
  psychographics?: Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
  [field: string]: any;
}

/** A question, or a whole conversation that ends with one. */
export type Question = string | { role: "user" | "assistant"; content: string; attachments?: string[] }[];

/** What a twin answers when you do not ask for another format. */
export interface TwinAnswer {
  answer: string;
  reason: string;
}

export interface AskOptions {
  /** A JSON schema for the answer. Not together with useVerbalizedSampling. */
  responseFormat?: object;
  temperature?: number;
  useWebSearch?: "never" | "auto" | "always";
  useVerbalizedSampling?: boolean;
}

export interface SurveyAnswer<T = TwinAnswer> {
  summary: string;
  /** Twin id to answer. */
  twinResponses: Record<string, T>;
}

export interface WaitOptions {
  /** Milliseconds between two looks. Default 5 seconds. */
  interval?: number;
  /** Milliseconds. Default 15 minutes, then it throws with code "still_waiting". */
  maxWait?: number;
}

export interface CallOptions {
  /** Fills the {names} in the path. */
  params?: Record<string, string | number | undefined>;
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
}

export class NeuroflashError extends Error {
  /** HTTP status. Undefined when there was no answer. */
  status?: number;
  /** neuroflash's own code, or one of: no_answer, not_json, still_waiting. */
  code?: string;
  /** Which fields were wrong. */
  details?: { field?: string; message: string }[];
  /** neuroflash support asks for this. */
  requestId?: string;
  /** The whole error answer. */
  body?: any;
  /** Seconds. */
  retryAfter?: number;
  /** The twin job that was started. Give it to waitForTwins(). */
  jobId?: string;
}

export interface ClientOptions {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
  tokenUrl?: string;
  /** Milliseconds for one try. Default 2 minutes. */
  timeout?: number;
  maxRetries?: number;
}

export class Neuroflash {
  constructor(options: ClientOptions);
  workspaces(): Promise<Workspace[]>;
  /** The ready-made groups, such as gen_z. */
  groups(options?: { language?: "en" | "de" }): Promise<Group[]>;
  /** The twins of a ready-made group, or your own ones. */
  twins(
    workspace: string,
    filter?:
      | { group: string; language?: string; twinIds?: string; order?: "asc" | "desc"; size?: number }
      | { group?: undefined; targetAudienceId?: string; name?: string; sort?: "name" | "createdAt"; order?: "asc" | "desc"; size?: number },
  ): AsyncGenerator<Twin, void, void>;
  /** Asks one twin. */
  ask<T = TwinAnswer>(workspace: string, twin: string, question: Question, options?: AskOptions): Promise<T>;
  /** Asks any number of twins, 20 at a time. Each batch is handed over when it is ready. */
  survey<T = TwinAnswer>(workspace: string, twinIds: Iterable<string>, question: Question, options?: AskOptions & { runRar?: boolean }): AsyncGenerator<SurveyAnswer<T>, void, void>;
  /** Creates twins for one of your audiences, waits for them and returns their ids. */
  createTwins(workspace: string, audience: string, count: number, options?: WaitOptions): Promise<string[]>;
  /** Waits for a job that was started before. */
  waitForTwins(workspace: string, audience: string, job: string, options?: WaitOptions): Promise<string[]>;
  /** Any other route, such as "/audience-service/v1/workspaces/{id}/target-audiences". */
  get<T = any>(path: string, options?: CallOptions): Promise<T>;
  post<T = any>(path: string, options?: CallOptions): Promise<T>;
  put<T = any>(path: string, options?: CallOptions): Promise<T>;
  delete<T = any>(path: string, options?: CallOptions): Promise<T>;
  /** Every item of a list that has pages. */
  all<T = any>(path: string, options?: CallOptions): AsyncGenerator<T, void, void>;
}
