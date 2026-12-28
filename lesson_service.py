#!/usr/bin/env python3
"""
Python Lesson, System Info, and Challenge Evaluation Service.
Called by Server.java to provide:
  --system   -> local CPU, RAM, GCC, Java, and Python details (JSON)
  --lessons  -> sample programs, chapter list and Practice Challenge (JSON)
  --problems -> raw problem statement files from the problems/ folder (JSON)
  --check    -> grades the Practice Challenge output read from stdin (JSON)
"""

# Keeps annotations such as list[str] and int | None working on Python 3.8 and 3.9.
from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path

SAMPLES = {
    "arithmetic": """#include <stdio.h>

int main(void) {
    int a = 15;
    int b = 4;

    printf("a = %d, b = %d\\n", a, b);
    printf("Addition       (a + b) = %d\\n", a + b);
    printf("Subtraction    (a - b) = %d\\n", a - b);
    printf("Multiplication (a * b) = %d\\n", a * b);
    printf("Int Division   (a / b) = %d\\n", a / b);
    printf("Remainder      (a %% b) = %d\\n", a % b);
    printf("Exact Division         = %.2f\\n", (double)a / b);
    return 0;
}
""",
    "interactive": """#include <stdio.h>

int main(void) {
    char name[64];
    int a, b;

    printf("Enter your name: ");
    if (scanf("%63s", name) != 1) return 1;

    printf("Enter two integers: ");
    if (scanf("%d %d", &a, &b) != 2) return 1;

    printf("\\nHello, %s!\\n", name);
    printf("%d + %d = %d\\n", a, b, a + b);
    printf("%d * %d = %d\\n", a, b, a * b);
    return 0;
}
""",
    "hello": """#include <stdio.h>

int main(void) {
    printf("Compiled and running on your local laptop processor!\\n");
    printf("sizeof(void*) = %zu bytes (%zu-bit)\\n", sizeof(void *), sizeof(void *) * 8);
    return 0;
}
""",
    "benchmark": """#include <stdio.h>
#include <time.h>

int main(void) {
    const long long limit = 50000000LL;
    volatile long long sum = 0;

    clock_t start = clock();
    for (long long i = 1; i <= limit; i++) {
        sum += i;
    }
    clock_t end = clock();

    double elapsed_ms = ((double)(end - start) / CLOCKS_PER_SEC) * 1000.0;
    printf("Sum 1..%lld = %lld\\n", limit, sum);
    printf("Computed locally in %.2f ms\\n", elapsed_ms);
    return 0;
}
""",
}

ARITHMETIC_LESSON = [
    {
        "title": "Addition (+) and Subtraction (-)",
        "paragraphs": [
            "In C, basic math works on numeric variables like `int` (whole numbers) using `+` and `-`.",
            "Use `printf(\"%d\\n\", value);` to print an integer result in the terminal.",
        ],
        "table": {
            "headers": ["Operator", "Meaning", "Example (a=12, b=5)"],
            "rows": [
                ["+", "Addition", "a + b -> 17"],
                ["-", "Subtraction", "a - b -> 7"],
            ],
        },
        "code": """#include <stdio.h>

int main(void) {
    int apples = 12;
    int oranges = 5;

    int total = apples + oranges;
    int difference = apples - oranges;

    printf("Apples: %d, Oranges: %d\\n", apples, oranges);
    printf("Addition (12 + 5)    = %d\\n", total);
    printf("Subtraction (12 - 5) = %d\\n", difference);
    return 0;
}
""",
    },
    {
        "title": "Multiplication (*) and Division (/)",
        "paragraphs": [
            "Use `*` to multiply and `/` to divide.",
            "To keep decimal precision during division, convert one side with `(double)a / b` and print with `%.2f`.",
        ],
        "callout": {
            "label": "Important C Rule",
            "text": "Dividing two `int` values drops the remainder! `7 / 2` evaluates to `3`, not `3.5`.",
        },
        "code": """#include <stdio.h>

int main(void) {
    int a = 7;
    int b = 2;

    printf("Multiplication (7 * 2)      = %d\\n", a * b);
    printf("Integer division (7 / 2)    = %d\\n", a / b);
    printf("Decimal division (double)   = %.2f\\n", (double)a / b);
    return 0;
}
""",
    },
    {
        "title": "Remainder / Modulo (%)",
        "paragraphs": [
            "The modulo operator `%` gives the remainder left over after integer division.",
            "Tip: Inside `printf`, write `%%` to display a literal `%` sign, and only use `%` on integers.",
        ],
        "table": {
            "headers": ["Expression", "Result", "Why"],
            "rows": [
                ["10 % 3", "1", "3 goes into 10 three times, 1 left"],
                ["17 % 2", "1", "Odd numbers leave remainder 1"],
                ["12 % 4", "0", "Divides evenly (no remainder)"],
            ],
        },
        "code": """#include <stdio.h>

int main(void) {
    int slices = 10;
    int people = 3;

    printf("%d slices / %d people = %d each\\n", slices, people, slices / people);
    printf("Leftover slices (%d %% %d) = %d\\n", slices, people, slices % people);

    int num = 17;
    printf("%d %% 2 = %d (non-zero means odd)\\n", num, num % 2);
    return 0;
}
""",
    },
    {
        "title": "Precedence & Shorthand (+=, ++)",
        "paragraphs": [
            "Just like algebra, C runs `*`, `/`, and `%` before `+` and `-`. Use parentheses `( )` whenever you want addition or subtraction first.",
            "C also includes compact assignment shortcuts to update a variable in place:",
        ],
        "table": {
            "headers": ["Shorthand", "Same As"],
            "rows": [
                ["score += 5;", "score = score + 5;"],
                ["score -= 2;", "score = score - 2;"],
                ["score++;", "score = score + 1;"],
            ],
        },
        "code": """#include <stdio.h>

int main(void) {
    int a = 2 + 3 * 4;     // * happens before +  -> 14
    int b = (2 + 3) * 4;   // () happens first    -> 20

    printf("2 + 3 * 4   = %d\\n", a);
    printf("(2 + 3) * 4 = %d\\n", b);

    int score = 10;
    score += 5;   // 15
    score++;      // 16
    printf("Final score = %d\\n", score);
    return 0;
}
""",
    },
    {
        "title": "Practice Challenge",
        "isChallenge": True,
        "paragraphs": [
            "Test what you learned! Click Load Starter, replace each `0` and `0.0` using `a = 15` and `b = 4`, then click Run and use Check Output in the TestCases panel.",
        ],
        "table": {
            "headers": ["Label", "Expected for 15 & 4"],
            "rows": [
                ["Sum / Diff / Prod", "19, 11, 60"],
                ["Quotient / Remainder", "3, 3"],
                ["Decimal", "3.75"],
            ],
        },
        "code": """#include <stdio.h>

int main(void) {
    int a = 15;
    int b = 4;

    printf("Sum        : %d\\n", a + b);  // Example completed!
    // TODO: Replace 0 and 0.0 below using a and b
    printf("Difference : %d\\n", 0);
    printf("Product    : %d\\n", 0);
    printf("Quotient   : %d\\n", 0);
    printf("Remainder  : %d\\n", 0);
    printf("Decimal    : %.2f\\n", 0.0);
    return 0;
}
""",
        "solutionCode": """#include <stdio.h>

int main(void) {
    int a = 15;
    int b = 4;

    printf("Sum        : %d\\n", a + b);
    printf("Difference : %d\\n", a - b);
    printf("Product    : %d\\n", a * b);
    printf("Quotient   : %d\\n", a / b);
    printf("Remainder  : %d\\n", a % b);
    printf("Decimal    : %.2f\\n", (double)a / b);
    return 0;
}
""",
    },
]

VARIABLE_DECLARATION = [
    {
        "paragraphs": [
            "In C, a **variable is a named spot in your computer's memory that holds a value you can read and change while your program runs**. Think of it like a labeled jar: the label is the variable's name, what fits inside depends on the jar's type, and the contents are the value.",
        ],
    },
    {
        "title": "How to Create and Use a Variable",
        "paragraphs": [
            "In C, you must tell the compiler the **data type** before the name so it knows how much memory to set aside and how to read the stored bits.",
        ],
    },
]

# Chapter -> parts -> content sections. Empty lists are content that is not written yet.
CHAPTERS = [
    {
        "title": "Topic",
        "parts": [
            {"title": "Variable declaration", "sections": VARIABLE_DECLARATION},
            {"title": "Variable changes", "sections": []},
            {"title": "Arithmetic operation", "sections": ARITHMETIC_LESSON[0:3]},
            {"title": "Complex arithmetic", "sections": ARITHMETIC_LESSON[3:4]},
            {"title": "Constants", "sections": []},
        ],
    },
] + [{"title": "Topic", "parts": []} for _ in range(4)]

PRACTICE_CHALLENGE = ARITHMETIC_LESSON[4]

PROBLEMS_DIR = Path(__file__).resolve().parent / "problems"
PROBLEM_SUFFIXES = {".txt", ".md", ".json"}
MAX_PROBLEM_FILE_BYTES = 256 * 1024


def get_folder_problems() -> dict:
    files = []
    if PROBLEMS_DIR.is_dir():
        for path in sorted(PROBLEMS_DIR.iterdir()):
            if (
                path.is_file()
                and path.suffix.lower() in PROBLEM_SUFFIXES
                and path.stat().st_size <= MAX_PROBLEM_FILE_BYTES
            ):
                files.append({"name": path.name, "content": path.read_text(encoding="utf-8", errors="replace")})
    return {"files": files}


def get_command_first_line(cmd: list[str]) -> str:
    try:
        out = subprocess.check_output(cmd, text=True, stderr=subprocess.STDOUT, timeout=3)
        return out.splitlines()[0].strip() if out else cmd[0]
    except Exception:
        return "Unavailable"


def get_system_info() -> dict:
    cpu_model = ""
    if platform.system() == "Windows":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                cpu_model = str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).strip()
        except Exception:
            cpu_model = ""
    else:
        cpuinfo_path = Path("/proc/cpuinfo")
        if cpuinfo_path.exists():
            for line in cpuinfo_path.read_text(errors="replace").splitlines():
                if line.lower().startswith("model name"):
                    cpu_model = line.split(":", 1)[1].strip()
                    break
                if not cpu_model and line.lower().startswith("hardware"):
                    cpu_model = line.split(":", 1)[1].strip()

    if not cpu_model:
        cpu_model = platform.processor() or platform.machine()

    mem_gb = None
    if platform.system() == "Windows":
        try:
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                mem_gb = round(stat.ullTotalPhys / (1024 * 1024 * 1024), 1)
        except Exception:
            mem_gb = None
    else:
        meminfo_path = Path("/proc/meminfo")
        if meminfo_path.exists():
            for line in meminfo_path.read_text(errors="replace").splitlines():
                if line.startswith("MemTotal:"):
                    mem_gb = round(int(line.split()[1]) / (1024 * 1024), 1)
                    break

    gcc_path = shutil.which("gcc")
    return {
        "cpuModel": cpu_model,
        "cores": os.cpu_count() or 1,
        "arch": platform.machine(),
        "os": f"{platform.system()} {platform.release()}",
        "memTotalGb": mem_gb,
        "gccPath": gcc_path,
        "gccVersion": get_command_first_line([gcc_path, "--version"]) if gcc_path else "Not installed",
        "javaVersion": get_command_first_line(["java", "-version"]),
        "pythonVersion": f"Python {platform.python_version()}",
    }


def strip_ansi(text: str) -> str:
    return re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", text)


def evaluate_challenge(output_text: str, exit_code: int | None) -> dict:
    if exit_code is None:
        return {
            "ok": False,
            "message": "Run your program first (click Run or press Ctrl+Enter), then click Check Output.",
        }
    if exit_code != 0:
        return {
            "ok": False,
            "message": f"Your last run exited with code {exit_code}. Fix any compiler/runtime errors and Run again.",
        }

    clean = strip_ansi(output_text)
    checks = [
        ("Sum", r"Sum\s*:\s*(-?\d+)", "19", "Use a + b"),
        ("Difference", r"Difference\s*:\s*(-?\d+)", "11", "Use a - b"),
        ("Product", r"Product\s*:\s*(-?\d+)", "60", "Use a * b"),
        ("Quotient", r"Quotient\s*:\s*(-?\d+)", "3", "Use integer division a / b"),
        ("Remainder", r"Remainder\s*:\s*(-?\d+)", "3", "Use modulo a % b"),
        ("Decimal", r"Decimal\s*:\s*(-?\d+\.\d+)", "3.75", "Cast one operand first: (double)a / b"),
    ]

    for label, pattern, expected, hint in checks:
        match = re.search(pattern, clean)
        if not match:
            return {
                "ok": False,
                "message": f'Could not find "{label} : ..." in your output. Keep the printf labels from the starter code.',
            }
        if match.group(1) != expected:
            return {
                "ok": False,
                "message": f"{label} printed {match.group(1)}, expected {expected}. Hint: {hint}.",
            }

    return {
        "ok": True,
        "message": "Great job! All 6 C arithmetic operations (+, -, *, /, %, and double cast) passed.",
    }


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: lesson_service.py [--system|--lessons|--problems|--check]"}))
        sys.exit(2)

    cmd = sys.argv[1]
    if cmd == "--system":
        print(json.dumps(get_system_info()))
    elif cmd == "--lessons":
        print(json.dumps({"samples": SAMPLES, "chapters": CHAPTERS, "challenge": PRACTICE_CHALLENGE}))
    elif cmd == "--problems":
        print(json.dumps(get_folder_problems()))
    elif cmd == "--check":
        payload = json.loads(sys.stdin.read() or "{}")
        result = evaluate_challenge(payload.get("output", ""), payload.get("exitCode"))
        print(json.dumps(result))
    else:
        print(json.dumps({"error": f"Unknown flag: {cmd}"}))
        sys.exit(2)


if __name__ == "__main__":
    main()
