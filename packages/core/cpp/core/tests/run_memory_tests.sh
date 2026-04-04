#!/bin/bash

set -e

echo "Building memory tests..."
make -f Makefile clean
make -f Makefile asan
make -f Makefile valgrind

echo ""
echo "Running AddressSanitizer tests..."
ASAN_OPTIONS=detect_leaks=1:abort_on_error=1 ./test_memory_leaks_asan

if [ $? -eq 0 ]; then
    echo "AddressSanitizer: PASSED"
else
    echo "AddressSanitizer: FAILED - Memory issues detected"
    exit 1
fi

echo ""
echo "Running Valgrind tests..."
valgrind --leak-check=full \
         --show-leak-kinds=all \
         --track-origins=yes \
         --error-exitcode=1 \
         --quiet \
         ./test_memory_leaks

if [ $? -eq 0 ]; then
    echo "Valgrind: PASSED"
else
    echo "Valgrind: FAILED - Memory leaks detected"
    exit 1
fi

echo ""
echo "All memory tests passed"