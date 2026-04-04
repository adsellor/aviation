CC = clang
CFLAGS = -Wall -Wextra -Wpedantic -g -I..
LDFLAGS = -lpthread

SOURCES = ../aviation_coordinator.c \
          ../aviation_event_bus.c \
          ../aviation_queue.c \
          ../aviation_state_machine.c

asan: test_memory_leaks.c $(SOURCES)
	$(CC) $(CFLAGS) -fsanitize=address -fno-omit-frame-pointer $^ $(LDFLAGS) -o test_memory_leaks_asan

valgrind: test_memory_leaks.c $(SOURCES)
	$(CC) $(CFLAGS) $^ $(LDFLAGS) -o test_memory_leaks

test-asan: asan
	ASAN_OPTIONS=detect_leaks=1 ./test_memory_leaks_asan

test-valgrind: valgrind
	valgrind --leak-check=full --show-leak-kinds=all --track-origins=yes ./test_memory_leaks

analyze:
	scan-build $(CC) $(CFLAGS) test_memory_leaks.c $(SOURCES) $(LDFLAGS) -o test_memory_leaks
	cppcheck --enable=all --error-exitcode=1 $(SOURCES)

clean:
	rm -f test_memory_leaks test_memory_leaks_asan

.PHONY: asan valgrind test-asan test-valgrind analyze clean
