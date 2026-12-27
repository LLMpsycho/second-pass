# Run after json.awk with Droid's SessionStart input on stdin. Exits 0 when the
# input names the session that launched this one, as it does for a Task
# subagent, and 1 otherwise. Input it cannot parse counts as a user's session.
BEGIN { exit !(jparse() && jget("/calling_session_id") != "") }
