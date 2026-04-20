#!/bin/bash
# VBM ENGINE LAUNCHER — Mac & Linux
# Double-click in Finder or run: bash START-MAC-LINUX.sh

TEAL='\033[36m'
GOLD='\033[33m'
GREEN='\033[32m'
RED='\033[31m'
DIM='\033[2m'
BOLD='\033[1m'
RESET='\033[0m'

clear

echo ""
echo -e "${TEAL}  ██╗   ██╗██████╗ ███╗   ███╗${RESET}"
echo -e "${TEAL}  ██║   ██║██╔══██╗████╗ ████║${RESET}"
echo -e "${TEAL}  ██║   ██║██████╔╝██╔████╔██║${RESET}"
echo -e "${TEAL}  ╚██╗ ██╔╝██╔══██╗██║╚██╔╝██║${RESET}"
echo -e "${TEAL}   ╚████╔╝ ██████╔╝██║     ██║${RESET}"
echo -e "${TEAL}    ╚═══╝  ╚═════╝ ╚═╝     ╚═╝${RESET}"
echo ""
echo -e "${GOLD}  RESONANCE FIELD ENGINE${RESET}"
echo -e "${DIM}  1·2·4·8·7·5 · 3·6·9 · ∞${RESET}"
echo ""

# Change to script directory
cd "$(dirname "$0")"

# Check for Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}  ✗ Node.js not found${RESET}"
    echo ""
    echo "  VBM Engine requires Node.js to run a local server."
    echo "  This is a one-time setup."
    echo ""

    # Try to auto-install via nvm or brew
    if command -v brew &> /dev/null; then
        echo "  Homebrew detected. Install Node.js now? (y/n)"
        read -r answer
        if [[ "$answer" == "y" || "$answer" == "Y" ]]; then
            echo "  Installing Node.js via Homebrew..."
            brew install node
            echo -e "${GREEN}  ✓ Node.js installed${RESET}"
        fi
    else
        echo "  Download Node.js from: https://nodejs.org"
        echo "  Then run this script again."
        echo ""
        # Try to open the download page
        if command -v open &> /dev/null; then
            open "https://nodejs.org/en/download"
        elif command -v xdg-open &> /dev/null; then
            xdg-open "https://nodejs.org/en/download"
        fi
        read -p "  Press Enter to exit..."
        exit 1
    fi
fi

# Check Node version
NODE_MAJOR=$(node -e "console.log(process.versions.node.split('.')[0])")
if [ "$NODE_MAJOR" -lt 16 ]; then
    echo -e "${RED}  ✗ Node.js 16+ required (you have $(node --version))${RESET}"
    echo "  Please update Node.js at nodejs.org"
    read -p "  Press Enter to exit..."
    exit 1
fi

echo -e "${GREEN}  ✓ Node.js $(node --version)${RESET}"
echo ""

# Check launcher script exists
if [ ! -f "vbm-start.js" ]; then
    echo -e "${RED}  ✗ vbm-start.js not found${RESET}"
    echo "  Make sure all VBM engine files are in the same folder."
    read -p "  Press Enter to exit..."
    exit 1
fi

echo "  Starting VBM Engine server..."
echo "  Browser will open automatically."
echo -e "${DIM}  Press Ctrl+C to stop${RESET}"
echo ""

# On Mac, keep terminal open after close
if [[ "$OSTYPE" == "darwin"* ]]; then
    # If launched by double-click (not terminal), keep window open
    if [ -z "$TERM_PROGRAM" ] && [ -z "$TERM" ]; then
        node vbm-start.js
        echo ""
        read -p "  Press Enter to exit..."
    else
        node vbm-start.js
    fi
else
    node vbm-start.js
fi
