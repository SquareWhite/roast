// The text model for the file the server sent, by kind. FileView.tsx draws it.

import type { StateResponse } from "../../../src/shared/api.ts";
import { buildCodeModel } from "./codeModel.ts";
import { buildDocModel, type DocModel } from "./docModel.ts";

type Source = Pick<StateResponse, "kind" | "language" | "text">;

export function buildFileModel(s: Source): DocModel {
  if (s.kind === "code" || s.kind === "html") return buildCodeModel(s.text, s.language);
  return buildDocModel(s.text);
}

/** Same key, same model. */
export const fileModelKey = (s: Source) => `${s.kind}\0${s.language ?? ""}\0${s.text}`;
