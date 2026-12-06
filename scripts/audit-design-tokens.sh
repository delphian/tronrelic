#!/usr/bin/env bash
# Design token compliance audit.
#
# Reports drift from the token rules in docs/frontend/ui/ui-design-token-layers.md,
# so a reviewer can check a change without retyping the greps that find it:
#   1. Component or plugin stylesheets that reference a Layer 1 primitive
#      (--spacing-N, --radius-N, or the raw --font-size-* scale).
#   2. Colour literals (rgb, rgba, or six-digit hex) in component and plugin
#      stylesheets.
#   3. Blue or cyan literals in semantic-tokens.scss that should derive from
#      --color-primary or --color-secondary.
#
# Each check prints its hits, then a count of hits and files. Check 1 has a
# known backlog, so compare its hits against the files your change touched.
# This is a report, not a gate: it always exits 0.
#
# Usage: scripts/audit-design-tokens.sh [--summary]
#   --summary  print only the counts

set -uo pipefail

cd "$(dirname "$0")/.." || exit 1

summary_only=false
if [[ "${1:-}" == "--summary" ]]; then
    summary_only=true
fi

# Build output and installed packages hold copies of the source stylesheets,
# so searching them would count every hit twice.
EXCLUDES=(--exclude-dir=.next --exclude-dir=dist --exclude-dir=node_modules)

# Print one check's title with its hit and file counts, followed by the hits
# themselves unless --summary was passed.
report() {
    local title="$1"
    local hits="$2"
    local count=0
    local files=0
    if [[ -n "$hits" ]]; then
        count=$(printf '%s\n' "$hits" | wc -l)
        files=$(printf '%s\n' "$hits" | cut -d: -f1 | sort -u | wc -l)
    fi
    echo "== ${title}: ${count} hits in ${files} files"
    if [[ "$summary_only" == false && -n "$hits" ]]; then
        printf '%s\n' "$hits"
    fi
    echo
}

# A Layer 1 name may be followed by a closing parenthesis or by a fallback
# comma, because var(--spacing-7, 1rem) consumes the primitive just as
# var(--spacing-7) does.
layer1_hits=$(grep -rnE 'var\(\s*--(spacing-[0-9]+|radius-[1-6]|font-size-(xxs|xs|sm|base|md|lg|xl|2xl|3xl))\s*[,)]' \
    src/frontend src/plugins --include='*.scss' --include='*.css' "${EXCLUDES[@]}" \
    | grep -v 'app/semantic-tokens.scss')
report "Layer 1 references in component code" "$layer1_hits"

# One declaration can hold both a token and a literal, such as a border that
# takes its width from a token and its colour from rgba(), so the filter below
# removes comment lines only and never skips a line because it also uses var().
literal_hits=$(grep -rnE 'rgba?\(|#[0-9a-fA-F]{6}' \
    src/frontend/components src/frontend/modules src/frontend/features src/plugins \
    --include='*.scss' "${EXCLUDES[@]}" 2>/dev/null \
    | grep -vE '/\*|//')
report "Colour literals in component and plugin stylesheets" "$literal_hits"

brand_hits=$(grep -HnE 'rgba?\(([0-9]+,\s*){2}(2[0-9]{2}|1[5-9][0-9])' \
    src/frontend/app/semantic-tokens.scss)
report "Blue or cyan literals in semantic-tokens.scss" "$brand_hits"

exit 0
