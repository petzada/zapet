#!/usr/bin/env bash
# Publica em produção todo app de `apps/` que tem configuração do Wrangler (D-55, D-109).
#
# - Um app sem wrangler.jsonc/json/toml ainda não é Worker: fica de fora, sem erro.
# - Se o package.json do app tem o script `deploy`, roda ele (domínio próprio por `--domain`,
#   site estático em apps/web). Senão, usa o wrangler do próprio app quando ele o tem como
#   dependência, ou o wrangler fixado em WRANGLER_VERSION via `pnpm dlx`.
# - Tenta todos os apps e falha no fim se algum deploy falhou, para um Worker quebrado não
#   impedir os outros de subir.
# - Precisa de CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID no ambiente (o workflow só chama
#   este script quando os dois existem). Nada aqui imprime os valores.
set -euo pipefail

WRANGLER_VERSION="${WRANGLER_VERSION:-4}"

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] || [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  echo "CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID são obrigatórios." >&2
  exit 1
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

deployed=()
failed=()

for app in apps/*/; do
  app="${app%/}"
  if [ ! -f "$app/wrangler.jsonc" ] && [ ! -f "$app/wrangler.json" ] && [ ! -f "$app/wrangler.toml" ]; then
    echo "· $app: sem configuração do Wrangler, ainda não é Worker. Pulando."
    continue
  fi

  echo "::group::Deploy de $app"
  if node -e 'process.exit(require(process.argv[1]).scripts?.deploy ? 0 : 1)' "$root/$app/package.json" 2>/dev/null; then
    # O app diz como publica (ex.: o domínio próprio por `--domain`, ou o build antes).
    cmd=(pnpm --dir "$app" run deploy)
  elif [ -x "$app/node_modules/.bin/wrangler" ]; then
    cmd=(pnpm --dir "$app" exec wrangler deploy)
  else
    cmd=(pnpm --dir "$app" dlx "wrangler@${WRANGLER_VERSION}" deploy)
  fi
  if "${cmd[@]}"; then
    deployed+=("$app")
  else
    failed+=("$app")
    echo "::error title=Deploy falhou::$app"
  fi
  echo "::endgroup::"
done

if [ "${#deployed[@]}" -eq 0 ] && [ "${#failed[@]}" -eq 0 ]; then
  echo "::notice title=Nenhum Worker::Nenhum app tem configuração do Wrangler ainda. Nada a publicar."
  exit 0
fi

echo "Publicados: ${deployed[*]:-nenhum}"
if [ "${#failed[@]}" -gt 0 ]; then
  echo "Falharam: ${failed[*]}" >&2
  exit 1
fi
