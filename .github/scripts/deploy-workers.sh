#!/usr/bin/env bash
# Publica em produção todo app de `apps/` que tem configuração do Wrangler (D-55, D-109).
#
# - Um app sem wrangler.jsonc/json/toml ainda não é Worker: fica de fora, sem erro.
# - Também entra o app aninhado um nível abaixo (ex.: `apps/web/docs`), desde que seja pacote
#   do workspace (tem package.json) e tenha configuração do Wrangler. Pastas de código, build e
#   dependências do app de cima nunca têm as duas coisas e ficam de fora.
# - Usa o wrangler do próprio app quando ele o tem como dependência; senão, o wrangler
#   fixado em WRANGLER_VERSION via `pnpm dlx`.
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

has_wrangler_config() {
  [ -f "$1/wrangler.jsonc" ] || [ -f "$1/wrangler.json" ] || [ -f "$1/wrangler.toml" ]
}

apps=()
for app in apps/*/; do
  app="${app%/}"
  apps+=("$app")
  for nested in "$app"/*/; do
    nested="${nested%/}"
    case "$(basename "$nested")" in node_modules | dist | .wrangler) continue ;; esac
    if [ -f "$nested/package.json" ] && has_wrangler_config "$nested"; then
      apps+=("$nested")
    fi
  done
done

deployed=()
failed=()

for app in "${apps[@]}"; do
  if ! has_wrangler_config "$app"; then
    echo "· $app: sem configuração do Wrangler, ainda não é Worker. Pulando."
    continue
  fi

  echo "::group::Deploy de $app"
  if [ -x "$app/node_modules/.bin/wrangler" ]; then
    cmd=(pnpm exec wrangler deploy)
  else
    # `pnpm dlx` roda o wrangler no diretório de onde foi chamado, não no de `--dir`; sem o
    # `cd`, ele detectaria a raiz do workspace em vez do app. Por isso o subshell no app.
    cmd=(pnpm dlx "wrangler@${WRANGLER_VERSION}" deploy)
  fi
  if (cd "$app" && "${cmd[@]}"); then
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
