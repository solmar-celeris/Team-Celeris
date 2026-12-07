import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Code2, FileText, Pencil, RotateCcw, Sparkles } from "lucide-react";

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
type ParsedLatexField = { index: number; value: string };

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
  const key = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/^(?:pop ?)?procedimentos?$/.test(key)) return "procedimentos";
  return key;
}

function findFieldIndex(fields: DocumentField[], label: string) {
  const key = normalizeLabel(label);
  if (!key) return -1;
  const exact = fields.findIndex(field => normalizeLabel(field.label) === key);
  if (exact >= 0) return exact;
  return fields.findIndex(field => {
    const candidate = normalizeLabel(field.label);
    if (key === "procedimentos" || candidate === "procedimentos") return false;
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
          const previousRow = (table.rows || [])[(table.rows || []).indexOf(row) - 1];
          const sectionLabel = previousRow?.cells?.length === 1 ? previousRow.cells[0].text || "" : "";
          const marker = (cell.text || "").trim().match(/^\[\[?([^\]]+)\]\]?$/)?.[1];
          const procedureCell = cells.length === 1 && normalizeLabel(sectionLabel) === "procedimentos" && cell.blank;
          const label = marker && normalizeLabel(marker) === "procedimentos" ? marker : procedureCell ? sectionLabel : slot?.label || (cell.blank ? previousLabel : "");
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
  const replacements: Record<string, string> = {
    "\\": "\\textbackslash{}",
    "{": "\\{",
    "}": "\\}",
    "%": "\\%",
    "$": "\\$",
    "&": "\\&",
    "#": "\\#",
    "_": "\\_",
    "^": "\\textasciicircum{}",
    "~": "\\textasciitilde{}",
  };
  return value.replace(/[\\{}%$&#_^~]/g, character => replacements[character] || character);
}

function latexText(value: string) {
  return latexEscape(value).replace(/\r?\n/g, "\\\\\n");
}

function buildLatexSource(
  title: string,
  templateName: string,
  fields: DocumentField[],
  documentType: string,
  sector: string,
) {
  const lines = [
    "% SolMar.IA · editor de conteúdo para o template institucional",
    "% Edite o segundo argumento de cada \\CelerisField para alterar o documento.",
    "% A prévia à direita é sincronizada quando você aplica a fonte.",
    "\\documentclass[12pt,a4paper]{article}",
    "\\usepackage[utf8]{inputenc}",
    "\\usepackage[T1]{fontenc}",
    "\\usepackage[brazil]{babel}",
    "\\usepackage{geometry}",
    "\\usepackage{array,longtable}",
    "\\geometry{margin=2cm}",
    "\\newcommand{\\CelerisField}[2]{\\par\\noindent\\textbf{#1}\\par #2\\par\\medskip}",
    "\\begin{document}",
    "\\begin{center}",
    "\\Large\\textbf{" + latexEscape(title) + "}",
    "\\end{center}",
    "\\noindent\\textit{Template base: " + latexEscape(templateName) + "}\\par",
  ];
  if (documentType) lines.push("\\noindent\\textbf{Tipo:} " + latexEscape(documentType) + "\\par");
  if (sector) lines.push("\\noindent\\textbf{Setor:} " + latexEscape(sector) + "\\par");
  lines.push("", "% ---------- CAMPOS EDITÁVEIS ----------");
  fields.forEach(field => {
    lines.push("\\CelerisField{" + latexEscape(field.label) + "}{" + latexText(field.value) + "}");
  });
  lines.push("% ---------- FIM DOS CAMPOS ----------", "\\end{document}");
  return lines.join("\n");
}

function readLatexGroup(source: string, openingIndex: number) {
  if (source[openingIndex] !== "{") return null;
  let depth = 0;
  let value = "";
  for (let index = openingIndex; index < source.length; index++) {
    const character = source[index];
    if (character === "\\") {
      value += character;
      if (index + 1 < source.length) {
        value += source[index + 1];
        index++;
      }
      continue;
    }
    if (character === "{") {
      depth++;
      if (depth > 1) value += character;
      continue;
    }
    if (character === "}") {
      depth--;
      if (depth === 0) return { value, end: index + 1 };
      value += character;
      continue;
    }
    value += character;
  }
  return null;
}

function decodeLatexText(value: string) {
  return value
    .replace(/\\\\\r?\n/g, "\n")
    .replace(/\\textbackslash\{\}/g, "\u0000")
    .replace(/\\textasciicircum\{\}/g, "^")
    .replace(/\\textasciitilde\{\}/g, "~")
    .replace(/\\([{}%$&#_])/g, "$1")
    .replace(/\u0000/g, "\\");
}

function parseLatexFields(source: string, fields: DocumentField[]): ParsedLatexField[] {
  const parsed: ParsedLatexField[] = [];
  const commandPattern = /\\CelerisField\b/g;
  while (commandPattern.exec(source) !== null) {
    let cursor = commandPattern.lastIndex;
    while (/\s/.test(source[cursor] || "")) cursor++;
    const label = readLatexGroup(source, cursor);
    if (!label) continue;
    cursor = label.end;
    while (/\s/.test(source[cursor] || "")) cursor++;
    const value = readLatexGroup(source, cursor);
    if (!value) continue;
    const index = findFieldIndex(fields, decodeLatexText(label.value));
    if (index >= 0) parsed.push({ index, value: decodeLatexText(value.value) });
  }
  return parsed;
}

function formatSize(size: number) {
  if (size < 1024 * 1024) return Math.max(1, Math.round(size / 1024)) + " KB";
  return (size / 1024 / 1024).toFixed(2) + " MB";
}

export default function SolmariaDocumentStudio({
  title, templateName, templateLayout, fields, sourceFiles, sourceDetection,
  documentType, sector, onFieldChange,
}: Props) {
  const [activePane, setActivePane] = useState<"content" | "latex">("latex");
  const rendered = useMemo(() => renderTemplate(templateLayout, fields), [templateLayout, fields]);
  const latexSource = useMemo(
    () => buildLatexSource(title, templateName, fields, documentType, sector),
    [title, templateName, fields, documentType, sector],
  );
  const [latexDraft, setLatexDraft] = useState(latexSource);
  const [latexMessage, setLatexMessage] = useState("");
  const lineNumbersRef = useRef<HTMLPreElement>(null);
  const codeEditorRef = useRef<HTMLTextAreaElement>(null);
  const summary = sourceDetection?.subject || sourceDetection?.summary || "";
  const objective = sourceDetection?.objective || "";
  const lineCount = latexDraft.split("\n").length;

  useEffect(() => {
    if (activePane === "content") setLatexDraft(latexSource);
  }, [activePane, latexSource]);

  function applyLatexSource() {
    const updates = parseLatexFields(latexDraft, fields);
    if (!updates.length) {
      setLatexMessage("Nenhum comando \\CelerisField reconhecido. Preserve os comandos dos campos para sincronizar a prévia.");
      return;
    }
    updates.forEach(field => onFieldChange(field.index, field.value));
    setLatexMessage(updates.length + " campo(s) aplicado(s) à prévia do documento.");
  }

  function syncLineNumbers() {
    if (lineNumbersRef.current && codeEditorRef.current) {
      lineNumbersRef.current.scrollTop = codeEditorRef.current.scrollTop;
    }
  }

  return (
    <section className="solmaria-studio" aria-label="Editor LaTeX e prévia do documento">
      <div className="solmaria-studio-topbar">
        <span>EDITOR LATEX · SOLMAR.IA</span>
        <span>FONTE EDITÁVEL · PRÉVIA DO TEMPLATE AO LADO</span>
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
            <button type="button" role="tab" aria-selected={activePane === "latex"} className={activePane === "latex" ? "is-active" : ""} onClick={() => setActivePane("latex")}>
              <Code2 size={13} /> LaTeX
            </button>
            <button type="button" role="tab" aria-selected={activePane === "content"} className={activePane === "content" ? "is-active" : ""} onClick={() => setActivePane("content")}>
              <Pencil size={13} /> Campos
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
            <div className="solmaria-studio-code-workspace">
              <div className="solmaria-studio-code-toolbar">
                <span>main.tex</span>
                <span>{lineCount} linhas · UTF-8</span>
                <div>
                  <button type="button" onClick={() => { setLatexDraft(latexSource); setLatexMessage("Fonte restaurada a partir dos campos atuais."); }}>
                    <RotateCcw size={12} /> Restaurar
                  </button>
                  <button type="button" className="is-apply" onClick={applyLatexSource}>
                    <Check size={12} /> Aplicar ao documento
                  </button>
                </div>
              </div>
              <div className="solmaria-studio-code-editor">
                <pre ref={lineNumbersRef} className="solmaria-studio-line-numbers" aria-hidden="true">
                  {Array.from({ length: lineCount }, (_, index) => String(index + 1)).join("\n")}
                </pre>
                <textarea
                  ref={codeEditorRef}
                  className="solmaria-studio-code-input"
                  value={latexDraft}
                  spellCheck={false}
                  wrap="off"
                  aria-label="Código fonte LaTeX"
                  onChange={event => { setLatexDraft(event.target.value); setLatexMessage(""); }}
                  onScroll={syncLineNumbers}
                />
              </div>
              <p className="solmaria-studio-code-note">Edite o segundo argumento de cada <code>{"\\CelerisField{rótulo}{conteúdo}"}</code> e clique em “Aplicar ao documento”. A prévia será atualizada sem alterar o template original.</p>
              {latexMessage && <p className="solmaria-studio-latex-message" role="status">{latexMessage}</p>}
            </div>
          )}
        </aside>
        <section className="solmaria-studio-preview" aria-label="Prévia do documento">
          <div className="solmaria-studio-preview-heading">
            <div><small>PRÉ-VISUALIZAÇÃO DO TEMPLATE</small><strong>{templateName}</strong></div>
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
