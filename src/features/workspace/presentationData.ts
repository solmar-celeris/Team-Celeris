import type { SupabaseClient } from "@supabase/supabase-js";
export type Grid = { comparison: boolean; rows: string[][] };
export function grid(input: unknown): Grid {
  const value = input as Partial<Grid>;
  const rows = value?.rows;
  const cols = rows?.[0]?.length;
  if (
    !Array.isArray(rows) ||
    rows.length < 2 ||
    rows.length > 8 ||
    !cols ||
    cols < (value.comparison ? 3 : 2) ||
    cols > 5 ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== cols ||
        row.some(
          (cell) =>
            (typeof cell !== "string" && typeof cell !== "number") ||
            String(cell).length > 90,
        ),
    )
  )
    throw Error(
      "Revise a tabela. Use 2–8 linhas, até 5 colunas iguais e 90 caracteres por célula. Comparações exigem pelo menos 3 colunas.",
    );
  return {
    comparison: value.comparison === true,
    rows: rows.map((row) => row.map(String)),
  };
}
export function cellStyle(data: Grid, r: number, c: number) {
  const label = data.comparison && c === 0;
  return {
    background:
      r === 0
        ? data.comparison && c > 0
          ? "08786F"
          : "103F61"
        : label
          ? "CDE6F2"
          : r % 2
            ? "F2F7FA"
            : "E4EFF5",
    color: r === 0 ? "FFFFFF" : "10364E",
    bold: r === 0 || label,
  };
}
export function points(data: Grid) {
  const longest = Math.max(...data.rows.flat().map((v) => v.length));
  return Math.max(
    10,
    Math.min(
      19,
      Math.floor(310 / data.rows.length / 2.5),
      Math.floor(
        Math.sqrt(
          (310 * 790) /
            (data.rows.length *
              data.rows[0].length *
              Math.max(1, longest) *
              0.85),
        ),
      ),
    ),
  );
}
export type Photo = { id: string; name: string; folder: string };
async function drive(client: SupabaseClient, body: Record<string, string>) {
  const { data, error } = await client.functions.invoke("google-drive", {
    body,
  });
  if (error || data?.error || !data)
    throw Error(data?.error || error?.message || "Drive indisponível");
  return data;
}
export async function photos(client: SupabaseClient, query: string) {
  const terms = [
    ...new Set(
      query
        .split(/[,;]+/)
        .map((t) => t.trim().slice(0, 90))
        .filter(Boolean),
    ),
  ].slice(0, 4);
  const queue = terms.map((search) => ({
    search,
    parent_folder_id: "",
    folder: "",
  }));
  const seen = new Set<string>(),
    items: Photo[] = [];
  let partial = false;
  for (let i = 0; i < queue.length && i < 14 && items.length < 40; i++) {
    const { folder, ...params } = queue[i];
    const data = await drive(client, { action: "list_files", ...params });
    if (!Array.isArray(data.files)) throw Error("Resposta do Drive inválida.");
    partial ||= Boolean(data.nextPageToken);
    for (const f of data.files) {
      if (!f.id || typeof f.name !== "string" || seen.has(f.id)) continue;
      seen.add(f.id);
      if (f.mimeType === "application/vnd.google-apps.folder") {
        if (queue.length < 14)
          queue.push({
            search: "",
            parent_folder_id: f.id,
            folder: [folder, f.name].filter(Boolean).join(" / "),
          });
        else partial = true;
      } else if (
        ["image/jpeg", "image/png"].includes(f.mimeType) &&
        Number(f.size || 0) <= 8388608
      ) {
        items.push({ id: f.id, name: f.name, folder });
        if (items.length >= 40) {
          partial = true;
          break;
        }
      }
    }
  }
  return { items, partial };
}
export async function downloadPhoto(client: SupabaseClient, f: Photo) {
  const data = await drive(client, { action: "read_file_ai", file_id: f.id });
  if (
    !["image/jpeg", "image/png"].includes(data.mime_type) ||
    !data.content_base64
  )
    throw Error("Foto indisponível.");
  const bytes = Uint8Array.from(atob(data.content_base64), (c) =>
    c.charCodeAt(0),
  );
  if (bytes.length > 8388608) throw Error("A foto ultrapassa 8 MB.");
  return new File([bytes], f.name, { type: data.mime_type });
}
