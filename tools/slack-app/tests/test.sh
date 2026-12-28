#!/bin/bash
# Link the real CLI against local AX data. This binary cannot access Slack.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
/usr/bin/clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Foundation \
	tests/access.m -o "$work/access"
"$work/access"
cp main.blood package.blood mac.h conversation.m watch.py tests/watch_test.py "$work/"
cp tests/fixture.m "$work/mac.m"
cd "$work"
blood build --dev -o "$work/slack-app"
HOME="$work" uv run --offline --no-project --no-config --python /usr/bin/python3 watch_test.py
window='雑談 | Workspace'
body=$'下書き\n$(whoami) "test"'
snapshot=$(CASE=draft ./slack-app read)
label=$(jq -er '.composer // empty' <<<"$snapshot")
[[ $label == "O'Brien / \"雑談\" にメッセージを送信" ]]
jq -e --arg window "$window" '
	.window == $window and .draft == "既存の下書き" and
	.text == ["こんにちは", "quote: \"\n続き"]' <<<"$snapshot" >/dev/null
CASE=bgDraft ./slack-app read | jq -e --argjson expected "$snapshot" '. == $expected' >/dev/null
CASE=bgAmbiguous ./slack-app read | jq -e '.composer == null and .draft == null and .text[0] == "こんにちは"' >/dev/null
printf '%s' "$body" >input
printf '%s\n' "$body" >expected
./slack-app write "$window" "$label" <input >written
cmp expected written
CASE='bg' ./slack-app write "$window" "$label" <input >written
cmp expected written
CASE=bgQuill ./slack-app read | jq -e '.draft == ""' >/dev/null
CASE=bgQuillNewline ./slack-app read | jq -e '.draft == "\n"' >/dev/null
CASE=bgQuill ./slack-app write "$window" "$label" <input >written
cmp expected written
for state in bgDelayed bgDelayedTimeout; do
	CASE=$state ./slack-app write "$window" "$label" <input >written
	cmp expected written # one write, even when AX times out before the draft appears
done
expect_refusal() {
	local status=0
	CASE=$1 ./slack-app write "$2" "$3" <input >written 2>err || status=$?
	[[ $status == 1 && -s err ]]
	if [[ $1 == uncertain || $1 == switched ]]; then
		cmp expected written # once only, even if verification failed
	else
		[[ ! -s written ]]
	fi
}
expect_refusal wrong '雑談 | Another workspace' "$label"
expect_refusal wrong "$window" 'Message #other'
expect_refusal bg "$window" 'Message #other'
for state in draft missing search other readonly changed uncertain switched unfocused \
	bgDraft bgAmbiguous bgIncomplete bgOther bgActivated bgLabelError bgChildrenError \
	bgQuillNewline bgQuillText; do
	expect_refusal "$state" "$window" "$label"
done
CASE=bgWorkspace ./slack-app workspace list | jq -e '
	. == [{"name":"First","current":true},{"name":"第二 Team","current":false}]' >/dev/null
CASE=bgWorkspace ./slack-app workspace use First
CASE=bgWorkspace ./slack-app workspace use '第二 Team'
target='開発 - 第二 Team - Slack'
CASE=bgWorkspaceSuffix ./slack-app workspace use '第二 Team'
CASE=bgWorkspaceReady ./slack-app read --workspace '第二 Team' |
	jq -e --arg title "$target" '.window == $title and .composer == "Message #dev"' >/dev/null
CASE=bgWorkspaceReady ./slack-app write --workspace '第二 Team' "$target" 'Message #dev' <input >written
cmp expected written
refuse_workspace() {
	local state=$1 status=0
	shift
	CASE=$state ./slack-app "$@" <input >written 2>err || status=$?
	[[ $status == 1 && -s err && ! -s written ]]
}
refuse_workspace bgWorkspace workspace use Unknown
refuse_workspace bgWorkspaceDuplicate read --workspace First
refuse_workspace bgWorkspaceNoPress read --workspace '第二 Team'
refuse_workspace bgWorkspaceSuffix read --workspace '第二 Team'
refuse_workspace bgWorkspaceStale read --workspace '第二 Team'
refuse_workspace bgChannel read --workspace '第二 Team' --channel 雑談
refuse_workspace bgWorkspaceDisabled workspace use '第二 Team'
refuse_workspace bgWorkspaceFailed workspace use '第二 Team'
refuse_workspace bgWorkspaceMoved write --workspace '第二 Team' "$target" 'Message #dev'
refuse_workspace bgWorkspaceNoPress write --workspace '第二 Team' "$target" 'Message #dev'
refuse_workspace bgWorkspaceStale write --workspace '第二 Team' '雑談 - First - Slack' "$label"
refuse_workspace bgWorkspaceDuplicate write --workspace First '雑談 - First - Slack' "$label"
refuse_workspace bgWorkspace write --workspace '第二 Team' '雑談 - First - Slack' "$label"
refuse_workspace bgWorkspace write --workspace First "$target" 'Message #dev'
refuse_workspace bg workspace list
refuse_workspace bgNoWindow workspace list
refuse_workspace bgNoWindow read --workspace First
refuse_workspace bgNoWindow write --workspace First "$target" 'Message #dev'
printf 'slack-app: offline workspace selection and target checks passed\n'
channel_window='雑談 (Channel) - First - Slack'
CASE=bgChannel ./slack-app read --channel '#雑談' --workspace First |
	jq -e --arg title "$channel_window" '.window == $title and .text == ["こんにちは"] and .composer == "Message to 雑談"' >/dev/null
refuse_workspace bgChannel read --workspace First --channel 開発
refuse_workspace bgChannelHidden read --channel 開発
refuse_workspace bgChannelOldHeader read --channel 雑談
refuse_workspace bgChannelSplit read --channel 雑談
CASE=bgChannel ./slack-app write --workspace First --channel 雑談 "$channel_window" 'Message to 雑談' <input >written
cmp expected written
CASE=bgChannel ./slack-app write --channel '#雑談' "$channel_window" 'Message to 雑談' <input >written
cmp expected written
CASE=bgChannelUnread ./slack-app read --workspace First --channel 雑談 |
	jq -e '.window == "* 雑談 (Channel) - First - 3 new items - Slack" and .text == ["こんにちは"]' >/dev/null
CASE=bgChannelJapanese ./slack-app write --channel 雑談 "$channel_window" '#雑談 へのメッセージ' <input >written
cmp expected written
refuse_workspace bgChannelStale read --channel 雑談
refuse_workspace bgChannelOldHeader write --channel 雑談 "$channel_window" 'Message to 雑談'
refuse_workspace bgChannelBusy read --channel missing
refuse_workspace bgChannelDuplicate read --channel 雑談
refuse_workspace bgChannel read --channel '#'
refuse_workspace bgChannel read --channel 'two words'
refuse_workspace bgChannelDraft write --channel 雑談 "$channel_window" 'Message to 雑談'
refuse_workspace bgChannelStale write --channel 雑談 "$channel_window" 'Message to 雑談-other'
refuse_workspace bgChannelNoPress write --channel 開発 "$channel_window" 'Message to 雑談'
refuse_workspace bgChannelNoPress write --channel 雑談 --workspace '第二 Team' "$channel_window" 'Message to 雑談'
refuse_workspace bgChannelDM read --channel 開発
grep -q 'channel not confirmed' err
printf 'slack-app: offline passive channel read, draft and refusal checks passed\n'
