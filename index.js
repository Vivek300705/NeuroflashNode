import { setTimeout as sleep } from "node:timers/promises";

const MAX_WAIT_MS = 60_000;
const MAX_TWINS = 20; // neuroflash's limit for one group question
const TWINS = "/digital-twin-service/v1";

export class NeuroflashError extends Error {
  constructor(message, { status, code, details, requestId, body, retryAfter, jobId, cause } = {}) {
    super(message, { cause });
    this.name = "NeuroflashError";
    this.status = status; // undefined when there was no answer
    this.code = code;
    this.details = details; // [{ field, message }] when a field was wrong
    this.requestId = requestId; // neuroflash support asks for this
    this.body = body; // the whole error answer
    this.retryAfter = retryAfter; // seconds
    this.jobId = jobId; // the twin job that can be waited for again
  }
}

const segment = (name, value) => {
  const text = String(value ?? "");
  if (!text || text === "." || text === "..") throw new TypeError(`"${name}" is missing or not usable in a path`);
  return encodeURIComponent(text);
};

const question = (value) => (typeof value === "string" ? [{ role: "user", content: value }] : value);

export class Neuroflash {
  #credentials;
  #options;
  #token;

  constructor({ clientId, clientSecret, ...options } = {}) {
    if (!clientId || !clientSecret) throw new TypeError("Neuroflash needs a clientId and a clientSecret");
    this.#credentials = { grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret, scope: "openid" };
    this.#options = {
      baseUrl: "https://app.neuroflash.com/api",
      tokenUrl: "https://id.neuroflash.com/oauth/v2/token",
      timeout: 120_000,
      maxRetries: 3,
      ...options,
    };
  }

  get(path, options) {
    return this.#request("GET", path, options);
  }
  post(path, options) {
    return this.#request("POST", path, options);
  }
  put(path, options) {
    return this.#request("PUT", path, options);
  }
  delete(path, options) {
    return this.#request("DELETE", path, options);
  }

  /** Every item of a list, page after page. */
  async *all(path, { query, ...options } = {}) {
    for (let page = query?.page ?? 1; ; page++) {
      const answer = await this.get(path, { ...options, query: { size: 100, ...query, page } });
      yield* answer.data;
      if (!answer.data.length || page >= answer.page.totalPages) return;
    }
  }

  async workspaces() {
    const answer = await this.get("/workspace-service/v1/workspaces");
    // neuroflash's guides show the second shape, its API file the first.
    return answer.data ?? answer._embedded.workspaces;
  }

  groups({ language } = {}) {
    return this.get(`${TWINS}/static-groups`, { query: { language } });
  }

  /** The twins of a ready-made group, or your own ones. */
  twins(workspace, { group, ...query } = {}) {
    const path = group ? `${TWINS}/workspaces/{workspace}/static-groups/{group}/twins` : `${TWINS}/workspaces/{workspace}/twins`;
    return this.all(path, { params: { workspace, group }, query });
  }

  /** Asks one twin. */
  ask(workspace, twin, messages, options) {
    return this.post(`${TWINS}/workspaces/{workspace}/twins/{twin}/chat-completions`, {
      params: { workspace, twin },
      body: { ...options, messages: question(messages) },
    });
  }

  /** Asks any number of twins, 20 at a time. Each batch is handed over when it is ready, so an error later on loses nothing. */
  async *survey(workspace, twinIds, messages, options) {
    const ids = [...new Set(twinIds)];
    for (let i = 0; i < ids.length; i += MAX_TWINS) {
      yield await this.post(`${TWINS}/workspaces/{workspace}/twin-group-chat-completions`, {
        params: { workspace },
        body: { ...options, messages: question(messages), twinIds: ids.slice(i, i + MAX_TWINS) },
      });
    }
  }

  /** Creates twins for one of your audiences, waits for them and returns their ids. */
  async createTwins(workspace, audience, count, options) {
    const { id } = await this.post(`${TWINS}/workspaces/{workspace}/target-audiences/{audience}/twin-creation-jobs`, {
      params: { workspace, audience },
      body: { numberOfTwinsToCreate: count },
    });
    return this.waitForTwins(workspace, audience, id, options);
  }

  /** Waits for a job that was started before. */
  async waitForTwins(workspace, audience, job, { interval = 5000, maxWait = 15 * 60_000 } = {}) {
    const giveUp = Date.now() + maxWait;
    for (;;) {
      const answer = await this.get(`${TWINS}/workspaces/{workspace}/target-audiences/{audience}/twin-creation-jobs/{job}`, {
        params: { workspace, audience, job },
      }).catch((error) => {
        error.jobId = job;
        throw error;
      });
      if (answer.successful) return answer.createdTwinIds;
      // The docs name no "failed" state, only up to 10 tries, so a job that never succeeds ends here.
      if (Date.now() + interval > giveUp) {
        throw new NeuroflashError(`Twin job ${job} is not done after ${answer.retries} retries`, { code: "still_waiting", jobId: job, body: answer });
      }
      await sleep(interval);
    }
  }

  async #request(method, path, { params, query = {}, body } = {}) {
    const url = new URL(this.#options.baseUrl + path.replace(/\{(\w+)\}/g, (_, name) => segment(name, params?.[name])));
    for (const [name, value] of Object.entries(query)) if (value != null) url.searchParams.set(name, value);
    const headers = { accept: "application/json" };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(body);
    }

    const send = async (token) => {
      headers.authorization = `Bearer ${await token}`;
      return this.#retry(method === "GET", () => this.#once(url, { method, headers, body }));
    };
    const token = this.#getToken();
    try {
      return await send(token);
    } catch (error) {
      if (error.status !== 401) throw error;
      // The token ran out early. Get a new one, unless another call already did.
      if (this.#token?.value === token) this.#token = undefined;
      return send(this.#getToken());
    }
  }

  /** One token for all calls, also when they start at the same moment. */
  #getToken() {
    if (!this.#token || Date.now() >= this.#token.until) {
      const token = { until: Infinity };
      token.value = this.#retry(true, () => this.#once(this.#options.tokenUrl, { method: "POST", body: new URLSearchParams(this.#credentials) })).then(
        ({ access_token, expires_in }) => {
          token.until = Date.now() + (expires_in - 60) * 1000;
          return access_token;
        },
      );
      token.value.catch(() => {
        if (this.#token === token) this.#token = undefined;
      });
      this.#token = token;
    }
    return this.#token.value;
  }

  // neuroflash has no idempotency keys and questions use up credits, so only calls that read are repeated without an answer.
  async #retry(repeatable, run) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        const { status } = error;
        const retryable = status === 429 || (repeatable && (!status || status >= 500));
        const backoff = Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);
        const wait = Math.max(backoff, (error.retryAfter ?? 0) * 1000);
        if (!retryable || attempt >= this.#options.maxRetries || wait > MAX_WAIT_MS) throw error;
        await sleep(wait);
      }
    }
  }

  async #once(url, init) {
    let response, text;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(this.#options.timeout) });
      text = await response.text(); // read here, so an answer that breaks off counts as lost
    } catch (cause) {
      throw new NeuroflashError(`No answer from neuroflash: ${cause.message}`, { code: "no_answer", cause });
    }
    const { status, headers } = response;
    const requestId = headers.get("x-request-id") ?? undefined;
    let body;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch (cause) {
      if (response.ok) throw new NeuroflashError("neuroflash answered with something that is not JSON", { status, code: "not_json", requestId, body: text, cause });
    }
    if (response.ok) return body;
    // The services answer in different ways: { error, code }, { errors: [{ field, message }] } or { detail: [{ loc, msg }] }.
    const list = body?.errors ?? (Array.isArray(body?.detail) ? body.detail.map(({ loc, msg }) => ({ field: loc?.join("."), message: msg })) : undefined);
    const fields = Array.isArray(list) ? list.map((d) => [d.field, d.message].filter(Boolean).join(": ")).join("; ") : "";
    const message = [body?.error, body?.error_description ?? body?.message, fields].filter((part) => typeof part === "string" && part).join(": ");
    throw new NeuroflashError(message || `neuroflash answered ${status}`, {
      status,
      code: body?.code ?? body?.translationKey,
      details: list,
      requestId,
      body: body ?? text,
      retryAfter: Number(headers.get("retry-after")) || undefined,
    });
  }
}
