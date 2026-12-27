#!/usr/bin/env bash
set -e

REPO_URL="https://github.com/sonukrmurmu/xavier-coding-club.git"
TARGET_DIR="xavier-coding-club"

has_java_21_plus() {
  command -v java >/dev/null 2>&1 || return 1
  local ver
  ver=$(java -version 2>&1 | awk -F'"' '/version/ {print $2}' | cut -d. -f1)
  [ -n "$ver" ] && [ "$ver" -ge 21 ] 2>/dev/null
}

need_install=0
command -v git >/dev/null 2>&1 || need_install=1
command -v gcc >/dev/null 2>&1 || need_install=1
command -v python3 >/dev/null 2>&1 || need_install=1
has_java_21_plus || need_install=1

if [ "$need_install" -eq 1 ]; then
  echo "Installing required tools (git, gcc, python3, Java 21+)..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update
    sudo apt-get install -y git gcc libc6-dev python3 openjdk-21-jdk
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --needed --noconfirm git gcc python jdk-openjdk
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y git gcc glibc-devel python3 java-21-openjdk-devel
  else
    echo "Unsupported package manager. Install git, gcc, python3, and JDK 21+ manually."
    exit 1
  fi
fi

if [ -f "./Server.java" ] && [ -f "./c_runner.c" ]; then
  echo "Already inside repository folder."
elif [ -f "../Server.java" ] && [ -f "../c_runner.c" ]; then
  cd ..
elif [ -f "./$TARGET_DIR/Server.java" ]; then
  cd "$TARGET_DIR"
else
  git clone "$REPO_URL" "$TARGET_DIR"
  cd "$TARGET_DIR"
fi

echo "Compiling c_runner..."
gcc -Wall -Wextra -Werror -O2 c_runner.c -o c_runner

echo ""
echo "Setup complete in: $(pwd)"
echo "To start the server, run:"
echo "  cd $(pwd) && java Server.java"
