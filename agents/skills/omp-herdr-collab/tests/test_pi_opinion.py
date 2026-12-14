#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Exercise the Pi subprocess boundary without a provider or user credentials."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/pi-opinion.py"


class PiOpinionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.pi = self.root / ".bun/bin/pi"
        self.pi.parent.mkdir(parents=True)
        self.pi.write_text('''#!/bin/sh
printf '%s\\n' "$@" >> args
cat > brief
printf '%s' "$ANSWER"
echo 'private diagnostic' >&2
exit "$STATUS"
''')
        self.pi.chmod(0o700)

    def ask(self, question=b"review", *args, herdr="1", status=0, answer="opinion"):
        return subprocess.run(
            [sys.executable, SCRIPT, *args], cwd=self.root, input=question, capture_output=True,
            env={"HOME": str(self.root), "PATH": os.defpath, "HERDR_ENV": herdr,
                 "STATUS": str(status), "ANSWER": answer}, check=False,
        )

    def test_only_read_tools_and_one_literal_question(self):
        question = "--tools bash\n@private\n$(touch injected)\n設計を見て".encode()
        result = self.ask(question)
        self.assertEqual((result.returncode, result.stderr), (0, b""))
        self.assertEqual(result.stdout, b"Pi (anthropic/claude-opus-5-5)\nopinion")
        self.assertTrue((self.root / "brief").read_bytes().endswith(question))
        self.assertFalse((self.root / "injected").exists())
        args = (self.root / "args").read_text().splitlines()
        self.assertEqual(args.count("--print"), 1)
        self.assertEqual(args[args.index("--model") + 1], "anthropic/claude-opus-5-5")
        self.assertEqual(args[args.index("--thinking") + 1], "high")
        self.assertEqual(args[args.index("--tools") + 1], "read,grep,find,ls")
        self.assertLessEqual(
            {"--no-session", "--no-extensions", "--no-skills", "--no-approve",
             "--no-prompt-templates", "--no-context-files"},
            set(args),
        )
        self.assertNotIn("@private", "\n".join(args))

    def test_refuses_before_launch(self):
        for question in (b"", "　\n".encode(), b"a\0b", b"\xff", b"x" * 65537):
            with self.subTest(question_size=len(question)):
                self.assertNotEqual(self.ask(question).returncode, 0)
        self.assertNotEqual(self.ask(herdr="").returncode, 0)
        self.assertNotEqual(self.ask(b"review", "--extension", "other").returncode, 0)
        self.assertFalse((self.root / "args").exists())
        self.assertEqual(self.ask(b"x" * 65536).stdout, b"Pi (anthropic/claude-opus-5-5)\nopinion")

    def test_no_partial_or_empty_answer(self):
        for status, answer in [(1, "partial"), (0, ""), (0, " \n"), (0, "\u3000"), (0, "\u00a0"), (0, b"\xff")]:
            with self.subTest(status=status, answer=answer):
                result = self.ask(status=status, answer=answer)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")
                self.assertNotIn(b"private diagnostic", result.stderr)
                self.assertNotIn(b"Traceback", result.stderr)

    def test_preserves_whitespace_around_answer(self):
        answer = "\u3000根拠あり\u00a0\n"
        result = self.ask(answer=answer)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"Pi (anthropic/claude-opus-5-5)\n" + answer.encode())

    def test_missing_pi(self):
        self.pi.unlink()
        result = self.ask()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"cannot launch", result.stderr)


if __name__ == "__main__":
    unittest.main()
