/**
 * The requests this service answers, and what it answers to each. One list, sent in the
 * Workers runtime and over the network to a real Node.js server: the only difference the
 * two are allowed is the request id.
 *
 * The body is asserted field by field. A list that only looked at the status would be
 * passed by two services that are not the same service.
 */

/** The key the tests use. It is in the settings below and in no other place. */
export const KEY = "test-key-SECRET-1";

export const BINDINGS: Record<string, string> = {
  APP_NAME: "notes of the example",
  // A second customer, to prove that a note of one is not a note of the other.
  API_KEYS: JSON.stringify([
    { key: KEY, actor: "a1", customer: "c1" },
    { key: `${KEY}-other`, actor: "a2", customer: "c2" },
  ]),
};

export type Asked = {
  name: string;
  method: string;
  path: string;
  key?: string | null;
  body?: unknown;
  rawBody?: string;
  contentType?: string | null;
  status: number;
  /** What the body has to be, once the request id is taken out of it. */
  answer: unknown;
};

/** The notes are made with `countingIds` and `fixedClock`, so they are the same twice. */
export const AT = "2026-12-22T10:30:00.000Z";

export const ASKED: readonly Asked[] = [
  {
    name: "health",
    method: "GET",
    path: "/health",
    status: 200,
    answer: { success: true, data: { status: "ok" }, error: null },
  },
  {
    name: "about, with no credential",
    method: "GET",
    path: "/v1/about",
    status: 200,
    answer: { success: true, data: { name: "notes of the example" }, error: null },
  },
  {
    name: "create",
    method: "POST",
    path: "/v1/notes",
    key: KEY,
    body: { text: "the first note" },
    status: 201,
    answer: {
      success: true,
      data: { id: "note-1", text: "the first note", customerRef: "c1", createdAt: AT },
      error: null,
    },
  },
  {
    name: "read what was written",
    method: "GET",
    path: "/v1/notes/note-1",
    key: KEY,
    status: 200,
    answer: {
      success: true,
      data: { id: "note-1", text: "the first note", customerRef: "c1", createdAt: AT },
      error: null,
    },
  },
  {
    name: "the note of another customer is as if it were not there",
    method: "GET",
    path: "/v1/notes/note-1",
    key: `${KEY}-other`,
    status: 404,
    answer: { success: false, data: null, error: { code: "note_not_found", message: "Not found" } },
  },
  {
    name: "a note that does not exist",
    method: "GET",
    path: "/v1/notes/note-404",
    key: KEY,
    status: 404,
    answer: { success: false, data: null, error: { code: "note_not_found", message: "Not found" } },
  },
  {
    name: "no credential",
    method: "POST",
    path: "/v1/notes",
    body: { text: "nobody" },
    status: 401,
    answer: {
      success: false,
      data: null,
      error: { code: "unauthorized", message: "Unauthorized" },
    },
  },
  {
    name: "a credential that is not one of ours",
    method: "POST",
    path: "/v1/notes",
    key: "not-the-key",
    body: { text: "nobody" },
    status: 401,
    answer: {
      success: false,
      data: null,
      error: { code: "unauthorized", message: "Unauthorized" },
    },
  },
  {
    name: "a body that the schema refuses",
    method: "POST",
    path: "/v1/notes",
    key: KEY,
    body: { text: "" },
    status: 400,
    answer: {
      success: false,
      data: null,
      error: { code: "validation_error", message: "The input is not valid", fields: ["text"] },
    },
  },
  {
    // The refusal is of the object and not of one field, so the schema gives no path and
    // the answer names none. Reading the name out of what zod says would mean reading a
    // field of one library, and repeating a message that may carry a value.
    name: "a field in the body that nobody asked for",
    method: "POST",
    path: "/v1/notes",
    key: KEY,
    body: { text: "fine", colour: "blue" },
    status: 400,
    answer: {
      success: false,
      data: null,
      error: { code: "validation_error", message: "The input is not valid" },
    },
  },
  {
    name: "a body that is not JSON at all",
    method: "POST",
    path: "/v1/notes",
    key: KEY,
    rawBody: "{ not json",
    status: 400,
    answer: {
      success: false,
      data: null,
      error: { code: "json_invalid", message: "The body is not JSON" },
    },
  },
  {
    name: "an address nobody serves",
    method: "GET",
    path: "/v1/nowhere",
    key: KEY,
    status: 404,
    answer: { success: false, data: null, error: { code: "not_found", message: "Not found" } },
  },
  {
    name: "the right address with the wrong method",
    method: "DELETE",
    path: "/v1/notes/note-1",
    key: KEY,
    status: 404,
    answer: { success: false, data: null, error: { code: "not_found", message: "Not found" } },
  },
];

/** Builds one of the requests above, against whatever address the service is at. */
export function requestOf(asked: Asked, where: string): Request {
  const headers: Record<string, string> = {};
  if (asked.key !== undefined && asked.key !== null)
    headers["authorization"] = `Bearer ${asked.key}`;
  const type = asked.contentType === undefined ? "application/json" : asked.contentType;
  const body = asked.rawBody ?? (asked.body === undefined ? undefined : JSON.stringify(asked.body));
  if (body !== undefined && type !== null) headers["content-type"] = type;
  return new Request(`${where}${asked.path}`, {
    method: asked.method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

/** The body of an answer, with the request id taken out: it is the one thing that differs. */
export function withoutTheId(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body;
  const read = body as { error?: Record<string, unknown> | null };
  if (read.error === null || read.error === undefined) return body;
  const { requestId, ...rest } = read.error;
  void requestId;
  return { ...body, error: rest };
}
