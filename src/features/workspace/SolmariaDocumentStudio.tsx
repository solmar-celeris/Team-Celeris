import { useMemo, useState } from "react";
import { Code2, FileText, Pencil, Sparkles } from "lucide-react";

type DocumentField = { label: string; value: string };
type SourceFile = { name: string; size: number };
type SourceDetection = { title?: string; subject?: string; summary?: string; objective?: string };
type TemplateCell = { column_index?: number; text?: string; blank?: boolean };
type TemplateRow = { row_index?: number; cells?: TemplateCell[] };
type TemplateTable = { table_index?: number; rows?: TemplateRow[] };
type TemplateSlot = { label?: string; table_index?: number; row_index?: number; column_index?: number };
type TemplateLayout = {
  text?: string;
  paragraphs?: string[];
  tables?: TemplateTable[];
  fillable_fields?: TemplateSlot[];
};
type RenderedCell = { text: string; isLabel: boolean; isValue: boolean };
type RenderedTable = { rows: Array<{ cells: RenderedCell[] }> };
type RenderedTemplate = { paragraphs: string[]; tables: RenderedTable[]; extraFields: DocumentField[] };

type Props = {
  title: string;
  templateName: string;
  templateLayout?: TemplateLayout | null;
  fields: DocumentField[];
  sourceFiles: SourceFile[];
  sourceDetection: SourceDetection | null;
  documentType: string;
  sector: string;
  onFieldChange: (index: number, value: string) => void;
};

function normalizeLabel(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function findFieldIndex(fields: DocumentField[], label: string) {
  const key = normalizeLabel(label);
  if (!key) return -1;
  const exact = fields.findIndex(field => normalizeLabel(field.label) === key);
  if (exact >= 0) return exact;
  return fields.findIndex(field => {
    const candidate = normalizeLabel(field.label);
    return candidate.length > 3 && key.length > 3 && (candidate.includes(key) || key.includes(candidate));
  });
}

function fillTokens(value: string, fields: DocumentField[]) {
  return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (token, label: string) => {
    const index = findFieldIndex(fields, label);
    return index >= 0 ? fields[index].value : token;
  });
}

function renderTemplate(layout: TemplateLayout | null | undefined, fields: DocumentField[]): RenderedTemplate {
  const consumed = new Set<number>();
  const tables: RenderedTable[] = (layout?.tables || []).map(table => ({
    rows: (table.rows || []).map(row => {
      const cells = row.cells || [];
      return {
        cells: cells.map((cell, cellIndex) => {
          const column = cell.column_index ?? cellIndex;
          const slot = (layout?.fillable_fields || []).find(item =>
            item.table_index === table.table_index &&
            item.row_index === row.row_index &&
            item.column_index === column
          );
          const previousLabel = cells[cellIndex - 1]?.text || "";
          const label = slot?.label || (cell.blank ? previousLabel : "");
          const fieldIndex = findFieldIndex(fields, label);
          if (fieldIndex >= 0) consumed.add(fieldIndex);
          const text = fieldIndex >= 0 ? fields[fieldIndex].value : fillTokens(cell.text || "", fields);
          const nextBlank = Boolean(cells[cellIndex + 1]?.blank);
          return {
            text,
            isLabel: Boolean(cell.text && nextBlank && !cell.blank),
            isValue: fieldIndex >= 0,
          };
        }),
      };
    }),
  }));
  const paragraphSource = Array.isArray(layout?.paragraphs) && layout.paragraphs.length
    ? layout.paragraphs
    : tables.length ? [] : String(layout?.text || "").split(/\r?\n/);
  const paragraphs = paragraphSource.map(paragraph => {
    const index = findFieldIndex(fields, paragraph.trim());
    if (index >= 0) {
      consumed.add(index);
      return fields[index].value;
    }
    return fillTokens(paragraph, fields);
  }).filter(paragraph => paragraph.trim());
  return { paragraphs, tables, extraFields: fields.filter((_, index) => !consumed.has(index)) };
}

function latexEscape(value: string) {
  return value
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([{}%$&#_])/g, "\\$1")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/~/g, "\\textasciitilde{}");
}

function latexText(value: string) {
  return latexEscape(value).replace(/\r?\n/g, "\\\\\n");
}

function buildLatexSource(
  title: string,
  templateName: string,
  rendered: RenderedTemplate,
  documentType: string,
  sector: string,
) {
  const lines = [
    "% Conteúdo organizado pela SolMarIA a partir do template: " + templateName,
    "% A execução no Drive preenche uma cópia do arquivo original.",
    "\\documentclass[12pt,a4paper]{article}",
    "\\usepackage[utf8]{inputenc}",
    "\\usepackage[T1]{fontenc}",
    "\\usepackage[brazil]{babel}",
    "\\usepackage{geometry}",
    "\\usepackage{array,longtable}",
    "\\geometry{margin=2cm}",
    "\\begin{document}",
    "\\begin{center}",
    "\\Large\\textbf{" + latexEscape(title) + "}",
    "\\end{center}",
  ];
  if (documentType) lines.push("\\noindent\\textbf{" + latexEscape(documentType) + "}\\par");
  if (sector) lines.push("\\noindent\\textbf{Setor:} " + latexEscape(sector) + "\\par");
  rendered.paragraphs.forEach(paragraph => lines.push("\\noindent " + latexText(paragraph) + "\\par"));
  rendered.tables.forEach(table => {
    const count = Math.max(1, ...table.rows.map(row => row.cells.length));
    const columns = "|" + Array.from({ length: count }, () => "p{" + (0.92 / count).toFixed(2) + "\\linewidth}|").join("");
    lines.push("\\begin{center}", "\\begin{longtable}{" + columns + "}", "\\hline");
    table.rows.forEach(row => lines.push(row.cells.map(cell => latexText(cell.text)).join(" & ") + " \\\\ \\hline"));
    lines.push("\\end{longtable}", "\\end{center}");
  });
  rendered.extraFields.forEach(field => {
    lines.push("\\subsection*{" + latexEscape(field.label) + "}");
    lines.push(latexText(field.value) + "\\par");
  });
  lines.push("\\end{document}");
  return lines.join("\n");
}

function formatSize(size: number) {
  if (size < 1024 * 1024) return Math.max(1, Math.round(size / 1024)) + " KB";
  return (size / 1024 / 1024).toFixed(2) + " MB";
}

export default function SolmariaDocumentStudio({
  title, templateName, templateLayout, fields, sourceFiles, sourceDetection,
  documentType, sector, onFieldChange,
}: Props) {
  const [activePane, setActivePane] = useState<"content" | "latex">("content");
  const rendered = useMemo(() => renderTemplate(templateLayout, fields), [templateLayout, fields]);
  const latexSource = useMemo(
    () => buildLatexSource(title, templateName, rendered, documentType, sector),
    [title, templateName, rendered, documentType, sector],
  );
  const summary = sourceDetection?.subject || sourceDetection?.summary || "";
  const objective = sourceDetection?.objective || "";

  return (
    <section className="solmaria-studio" aria-label="Editor e prévia do documento">
      <div className="solmaria-studio-topbar">
        <span>EDITOR DOCUMENTAL · SOLMARIA</span>
        <span>PRÉVIA SINCRONIZADA · AINDA NÃO SALVO</span>
      </div>
      <div className="solmaria-studio-grid">
        <aside className="solmaria-studio-source">
          <div className="solmaria-studio-section">
            <p className="solmaria-studio-kicker">ARQUIVO DE ORIGEM</p>
            {sourceFiles.map((file, index) => (
              <div className="solmaria-studio-source-file" key={file.name + index}>
                <FileText size={14} />
                <span>{file.name}</span>
                <small>{formatSize(file.size)}</small>
              </div>
            ))}
            {!sourceFiles.length && <div className="solmaria-studio-empty">Nenhum arquivo de origem anexado.</div>}
          </div>
          <div className="solmaria-studio-section">
            <p className="solmaria-studio-kicker"><Sparkles size={12} /> LEITURA DA IA</p>
            <div className="solmaria-studio-analysis">
              {summary && <p>{summary}</p>}
              {objective && <p><b>Objetivo identificado:</b> {objective}</p>}
              {!summary && !objective && <p>A IA organizou o conteúdo extraído e distribuiu as informações pelos campos identificados no modelo.</p>}
            </div>
            {sourceDetection?.title && <p className="solmaria-studio-preservation-note">Título detectado: <b>{sourceDetection.title}</b></p>}
          </div>
          <div className="solmaria-studio-tabs" role="tablist" aria-label="Fonte do documento">
            <button type="button" role="tab" aria-selected={activePane === "content"} className={activePane === "content" ? "is-active" : ""} onClick={() => setActivePane("content")}>
              <Pencil size={13} /> Conteúdo
            </button>
            <button type="button" role="tab" aria-selected={activePane === "latex"} className={activePane === "latex" ? "is-active" : ""} onClick={() => setActivePane("latex")}>
              <Code2 size={13} /> LaTeX
            </button>
          </div>
          {activePane === "content" ? (
            <div className="solmaria-studio-fields">
              {fields.map((field, index) => (
                <label className="solmaria-studio-field" key={field.label + index}>
                  <span>{field.label}</span>
                  <textarea
                    className={field.value.length > 240 ? "is-long" : ""}
                    rows={field.value.length > 240 ? 6 : 2}
                    value={field.value}
                    onChange={event => onFieldChange(index, event.target.value)}
                  />
                </label>
              ))}
            </div>
          ) : (
            <>
              <pre className="solmaria-studio-code">{latexSource}</pre>
              <p className="solmaria-studio-code-note">A fonte LaTeX é sincronizada com os campos. Ela representa a estrutura do conteúdo; o arquivo salvo preserva a formatação do template no Drive.</p>
            </>
          )}
        </aside>
        <section className="solmaria-studio-preview" aria-label="Prévia do documento">
          <div className="solmaria-studio-preview-heading">
            <div><small>PRÉ-VISUALIZAÇÃO DO MODELO</small><strong>{templateName}</strong></div>
            <span>A4 · RASCUNHO</span>
          </div>
          <div className="solmaria-studio-paper-scroll">
            <article className="solmaria-studio-paper">
              <header className="solmaria-studio-paper-title">
                <small>{templateName}</small>
                <h2>{title}</h2>
                <p>{documentType}{sector ? " · " + sector : ""}</p>
              </header>
              {rendered.paragraphs.map((paragraph, index) => (
                <p className="solmaria-studio-paper-paragraph" key={index}>{paragraph}</p>
              ))}
              {rendered.tables.map((table, tableIndex) => (
                <table className="solmaria-studio-paper-table" key={tableIndex}>
                  <tbody>{table.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>{row.cells.map((cell, cellIndex) => (
                      <td key={cellIndex} className={(cell.isLabel ? "is-label " : "") + (cell.isValue ? "is-value" : "")}>
                        {cell.text || "\u00a0"}
                      </td>
                    ))}</tr>
                  ))}</tbody>
                </table>
              ))}
              {rendered.extraFields.map((field, index) => (
                <section className="solmaria-studio-paper-field" key={field.label + index}>
                  <h3>{field.label}</h3><p>{field.value}</p>
                </section>
              ))}
              {!rendered.paragraphs.length && !rendered.tables.length && !rendered.extraFields.length && (
                <div className="solmaria-studio-empty">O modelo não retornou estrutura visual. A geração final ainda usará a cópia do arquivo original do Drive.</div>
              )}
              <p className="solmaria-studio-preservation-note">A prévia representa os campos e tabelas detectados. Cabeçalhos, logotipo, fontes e margens finais vêm do template original, que não será modificado.</p>
            </article>
          </div>
        </section>
      </div>
    </section>
  );
}
