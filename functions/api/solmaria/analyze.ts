// SolMarIA: provider-specific processing is paused until a new AI provider is configured.
export function onRequestPost(): Response {
  return Response.json({ error: "A automação inteligente da SolMarIA está desativada até a configuração de um novo provedor de IA.", code: "solmaria_ai_disabled" }, { status: 503, headers: { "Cache-Control": "no-store" } });
}
