// The text model for the file the server sent, by kind. FileView.tsx draws it.

import type { StateResponse } from "../../../src/shared/api.ts";
import { buildCodeModel } from "./codeModel.ts";
import { buildDocModel, type DocModel } from "./docModel.ts";

type Source = Pick<StateResponse, "kind" | "language" | "text">;

export function buildFileModel(s: Source): DocModel {
  if (s.kind === "code" || s.kind === "html") return buildCodeModel(s.text, s.language);
  return buildDocModel(s.text);
}

/**
 * What a view that loads the file by URL (PDF, image, the frame) keys it on:
 * a new session or a new version (live reload) loads it again.
 */
export const contentKey = (s: Pick<StateResponse, "session" | "version">) => `${s.session}:${s.version ?? ""}`;

/** Same key, same model. */
export const fileModelKey = (s: Source) => `${s.kind}\0${s.language ?? ""}\0${s.text}`;
