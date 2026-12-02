# Conexão Google Drive — Team Celeris

Esta etapa adiciona OAuth individual e operações iniciais de pesquisa, leitura, criação e atualização de Google Docs. A IA conversacional/autônoma será conectada em uma etapa posterior.

## Google Cloud

1. Crie ou selecione um projeto no Google Cloud Console.
2. Ative Google Drive API e Google Docs API.
3. Configure a tela de consentimento OAuth. Durante os testes, mantenha o app em modo de teste e inclua apenas as contas autorizadas como usuários de teste.
4. Crie uma credencial OAuth do tipo Aplicativo da Web.
5. Cadastre exatamente esta URI de redirecionamento: https://SEU-PROJETO.supabase.co/functions/v1/google-drive
6. Guarde o Client ID e Client Secret.

O escopo drive usado nesta etapa permite pesquisar e editar arquivos existentes aos quais a conta Google tem acesso. É amplo e sensível; mantenha os testes restritos e verifique os requisitos de aprovação/verificação do Google antes de liberar o OAuth publicamente.

## Secrets no Supabase

Gere uma chave AES de 32 bytes codificada em Base64 usando openssl rand -base64 32. Configure em Supabase → Edge Functions → Secrets:

- GOOGLE_CLIENT_ID
- GOOGLE_CLIENT_SECRET
- GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY (Base64 de exatamente 32 bytes)
- APP_LOGIN_URL = https://teamceleris.pages.dev

O ambiente das Edge Functions também precisa dos secrets padrão SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY.

Nunca coloque Client Secret, service role key, refresh token ou chave AES em variáveis VITE_, no código React ou em arquivos versionados.

## Migration e publicação

1. Confirme que o projeto Supabase conectado ao app é o mesmo projeto usado para publicar as Edge Functions. O supabase/config.toml do repositório contém um project_id legado diferente da URL Supabase documentada para o app; não publique migrations antes de conferir esse vínculo.
2. Aplique supabase/migrations/20261202120000_google_drive_oauth.sql no SQL Editor do projeto correto.
3. Publique a função com: supabase functions deploy google-drive --no-verify-jwt
4. Confirme que a URI de redirecionamento Google é idêntica à URL da função publicada, incluindo o project ref.

## Teste

1. Entre no Team Celeris com um perfil ativo.
2. Abra Agente Drive e conecte uma conta Google de teste.
3. Pesquise um arquivo de texto ou Google Docs.
4. Abra um Google Docs, altere o conteúdo e salve.
5. Crie um novo Google Docs e confira o arquivo no Drive.
6. Desconecte e confirme que o arquivo continua no Drive.

## Limites desta primeira etapa

- Cada usuário do Team Celeris autoriza sua própria conta Google.
- O backend valida o perfil ativo e criptografa tokens com AES-GCM.
- A prévia lê Google Docs, planilhas exportadas como CSV e arquivos de texto.
- A edição nesta interface é compatível com Google Docs; a edição de planilhas será uma etapa específica.
- Não há exclusão de arquivos.
- Esta entrega é a fundação operacional do Drive, ainda não o agente de IA. A etapa seguinte conecta o modelo às ferramentas de pesquisa, leitura, criação e edição, com trilha de auditoria.
