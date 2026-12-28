#!/usr/bin/env bash
#
# Sets up the local workbench with Protocol Studio in it, for the time its pull requests
# are open. It is bootstrap.sh (next to this file) with three repos cloned at their
# Studio branches instead of their main lines. See "Protocol Studio" in README.md.
#
#   scripts/local-workbench/studio-bootstrap.sh [target-dir] [flags]
#
#   target-dir         where to set it up (default ./ondc-studio-workbench)
#   --update           bring an existing setup's three Studio repos to the latest pushed
#                      commit, then reinstall and re-link the lib. Stop `npm run dev` first.
#   --spec <branch>    \
#   --skip-install      > passed on to bootstrap.sh, see its --help
#   --skip-docker      /
#
# Safe to re-run: finished steps are skipped, and a repo you moved to another branch is
# reported, never switched.

set -euo pipefail

# Once a pull request is merged, delete its line: bootstrap.sh then clones that repo's
# main line. When all three are, use bootstrap.sh itself.
STUDIO_BRANCHES="automation-frontend=feat/protocol-studio
automation-mock-runner-lib=feat/protocol-studio
automation-mock-playground-service=feat/studio-live-v2"
# automation-frontend#866 (into main-tech), automation-mock-runner-lib#1 and
# automation-mock-playground-service#44 (both into main).

HERE="$(cd "$(dirname "$0")" && pwd)"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
note() { printf '  \033[2m·\033[0m %s\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
die() {
	printf '\n  \033[31m✗ %s\033[0m\n' "$*" >&2
	exit 1
}
usage() { sed -n '3,18p' "$0" | sed 's/^# \{0,1\}//'; }

TARGET=""
UPDATE=0
SPEC=""
SKIPS=""
while [ $# -gt 0 ]; do
	case "$1" in
	--update) UPDATE=1 ;;
	--spec)
		[ $# -ge 2 ] || die "--spec needs a branch name, e.g. --spec draft-TRV11-2.1.0"
		SPEC="$2"
		shift
		;;
	--spec=*) SPEC="${1#--spec=}" ;;
	--skip-install | --skip-docker) SKIPS="$SKIPS $1" ;;
	-h | --help)
		usage
		exit 0
		;;
	-*) die "unknown flag: $1 (see --help)" ;;
	*) TARGET="$1" ;;
	esac
	shift
done
TARGET="${TARGET:-$PWD/ondc-studio-workbench}"
[ "$UPDATE" = 0 ] || [ -z "$SPEC$SKIPS" ] || die "--update takes no other flags"

# A repo that is already there must be on its Studio branch: bootstrap.sh leaves existing
# clones as they are, so anything else would quietly set up a workbench without Studio.
for entry in $STUDIO_BRANCHES; do
	repo="${entry%%=*}"
	branch="${entry#*=}"
	dir="$TARGET/$repo"
	if [ ! -d "$dir/.git" ]; then
		[ "$UPDATE" = 0 ] || die "$dir is not set up - run this without --update first"
		continue
	fi
	current="$(git -C "$dir" rev-parse --abbrev-ref HEAD)"
	[ "$current" = "$branch" ] ||
		die "$dir is on '$current', not '$branch'. Switch it (git -C \"$dir\" switch $branch), or use another target folder"
done

if [ "$UPDATE" = 1 ]; then
	TARGET="$(cd "$TARGET" && pwd)"
	bold "Updating the Studio repos in $TARGET"
	for entry in $STUDIO_BRANCHES; do
		repo="${entry%%=*}"
		branch="${entry#*=}"
		dir="$TARGET/$repo"
		before="$(git -C "$dir" rev-parse --short=9 HEAD)"
		git -C "$dir" fetch --quiet origin "$branch" || die "could not fetch $branch of $repo"
		git -C "$dir" merge --quiet --ff-only FETCH_HEAD ||
			die "$repo can't be fast-forwarded to origin/$branch - sort out your local changes in $dir, then re-run"
		after="$(git -C "$dir" rev-parse --short=9 HEAD)"
		if [ "$before" = "$after" ]; then note "$repo already up to date ($after)"; else ok "$repo $before → $after"; fi
	done
	# Always, even when nothing moved: an earlier --update may have stopped halfway.
	bold "Reinstalling dependencies and re-linking the lib"
	(cd "$TARGET" && npm run setup) || die "npm run setup failed - fix the error above and re-run with --update"
	bold "Updated."
	note "start it with: cd \"$TARGET\" && npm run dev"
	exit 0
fi

set -- "$TARGET"
for entry in $STUDIO_BRANCHES; do set -- "$@" --branch "$entry"; done
[ -z "$SPEC" ] || set -- "$@" --spec "$SPEC"
for flag in $SKIPS; do set -- "$@" "$flag"; done
"$HERE/bootstrap.sh" "$@"

cat <<EOF

  Protocol Studio
    Studio    http://localhost:5173/studio
    Update    $0 "$TARGET" --update
    Guide     $HERE/README.md, "Protocol Studio"
EOF
