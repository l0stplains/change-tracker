from difflib import unified_diff

MAX_DIFF_LINES = 4000
DIFF_PREVIEW_CHARS = 16_000


def unified_text_diff(previous: str, current: str) -> str:
    old_lines, new_lines = previous.splitlines(), current.splitlines()
    if len(old_lines) + len(new_lines) > MAX_DIFF_LINES:
        return (
            "[Diff truncated due to line count]\n"
            f"--- previous (excerpt)\n{previous[:DIFF_PREVIEW_CHARS]}\n"
            f"+++ current (excerpt)\n{current[:DIFF_PREVIEW_CHARS]}"
        )
    return "\n".join(unified_diff(
        old_lines, new_lines,
        fromfile="previous", tofile="current", lineterm="",
    ))
