#ifdef _WIN32

#define WIN32_LEAN_AND_MEAN
#include <fcntl.h>
#include <io.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>

static HANDLE g_job = NULL;
static HANDLE g_stdin_write = INVALID_HANDLE_VALUE;
static CRITICAL_SECTION g_out_lock;
static volatile LONG g_child_done = 0;

static long elapsed_ms_since_qpc(LARGE_INTEGER start, LARGE_INTEGER freq) {
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    return (long)(((now.QuadPart - start.QuadPart) * 1000LL) / freq.QuadPart);
}

static void write_raw_stdout(const char *buf, int len) {
    EnterCriticalSection(&g_out_lock);
    int sent = 0;
    while (sent < len) {
        int n = _write(1, buf + sent, (unsigned int)(len - sent));
        if (n <= 0) break;
        sent += n;
    }
    LeaveCriticalSection(&g_out_lock);
}

static void write_normalized_stdout(const char *buf, int len, int *prev_cr) {
    char out[8192];
    int pos = 0;
    for (int i = 0; i < len; i++) {
        char c = buf[i];
        if (c == '\n' && !(*prev_cr)) {
            if (pos + 2 >= (int)sizeof(out)) {
                write_raw_stdout(out, pos);
                pos = 0;
            }
            out[pos++] = '\r';
            out[pos++] = '\n';
        } else {
            if (pos + 1 >= (int)sizeof(out)) {
                write_raw_stdout(out, pos);
                pos = 0;
            }
            out[pos++] = c;
        }
        *prev_cr = (c == '\r');
    }
    if (pos > 0) {
        write_raw_stdout(out, pos);
    }
}

static BOOL write_all_handle(HANDLE h, const char *buf, DWORD len) {
    DWORD sent = 0;
    while (sent < len) {
        DWORD wrote = 0;
        if (!WriteFile(h, buf + sent, len - sent, &wrote, NULL) || wrote == 0) {
            return FALSE;
        }
        sent += wrote;
    }
    return TRUE;
}

static BOOL WINAPI console_ctrl_handler(DWORD ctrl_type) {
    (void)ctrl_type;
    if (g_job != NULL) {
        TerminateJobObject(g_job, 130);
    }
    return FALSE;
}

static int compile_c_source_win(const char *src_path, const char *bin_path, long *out_ms) {
    char unbuf_hdr[MAX_PATH];
    const char *slash = strrchr(src_path, '\\');
    const char *fslash = strrchr(src_path, '/');
    const char *sep = (slash && (!fslash || slash > fslash)) ? slash : fslash;
    if (sep) {
        size_t dir_len = (size_t)(sep - src_path);
        if (dir_len + 16 >= sizeof(unbuf_hdr)) dir_len = sizeof(unbuf_hdr) - 16;
        memcpy(unbuf_hdr, src_path, dir_len);
        unbuf_hdr[dir_len] = '\0';
        strcat(unbuf_hdr, "\\_win_unbuf.h");
    } else {
        strcpy(unbuf_hdr, "_win_unbuf.h");
    }

    FILE *hf = fopen(unbuf_hdr, "wb");
    if (hf) {
        fputs("#include <stdio.h>\n"
              "__attribute__((constructor)) static void _c_ide_unbuf(void) {\n"
              "    setvbuf(stdout, NULL, _IONBF, 0);\n"
              "    setvbuf(stderr, NULL, _IONBF, 0);\n"
              "}\n",
              hf);
        fclose(hf);
    }

    fprintf(stderr, "STATUS:COMPILING\n");
    fflush(stderr);

    const char *banner = "\x1b[90m$ gcc -Wall -Wextra -O2 main.c -o main.exe -lm\x1b[0m\r\n";
    write_raw_stdout(banner, (int)strlen(banner));

    LARGE_INTEGER freq, t_start;
    QueryPerformanceFrequency(&freq);
    QueryPerformanceCounter(&t_start);

    SECURITY_ATTRIBUTES sa;
    sa.nLength = sizeof(sa);
    sa.lpSecurityDescriptor = NULL;
    sa.bInheritHandle = TRUE;

    HANDLE hOutRead = NULL, hOutWrite = NULL;
    if (!CreatePipe(&hOutRead, &hOutWrite, &sa, 0)) {
        *out_ms = 0;
        return -1;
    }
    SetHandleInformation(hOutRead, HANDLE_FLAG_INHERIT, 0);

    char cmdline[4096];
    snprintf(cmdline, sizeof(cmdline),
             "gcc -Wall -Wextra -O2 -fdiagnostics-color=always -include \"%s\" \"%s\" -o \"%s\" -lm",
             unbuf_hdr, src_path, bin_path);

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    si.hStdOutput = hOutWrite;
    si.hStdError = hOutWrite;

    if (!CreateProcessA(NULL, cmdline, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
        CloseHandle(hOutWrite);
        CloseHandle(hOutRead);
        DeleteFileA(unbuf_hdr);
        const char *err = "\r\n\x1b[31mFailed to launch gcc. Ensure gcc is in PATH.\x1b[0m\r\n";
        write_raw_stdout(err, (int)strlen(err));
        *out_ms = elapsed_ms_since_qpc(t_start, freq);
        return 1;
    }

    CloseHandle(hOutWrite);

    char buf[4096];
    DWORD n = 0;
    int prev_cr = 0;
    while (ReadFile(hOutRead, buf, sizeof(buf), &n, NULL) && n > 0) {
        write_normalized_stdout(buf, (int)n, &prev_cr);
    }
    CloseHandle(hOutRead);

    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD exit_code = 1;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    DeleteFileA(unbuf_hdr);

    *out_ms = elapsed_ms_since_qpc(t_start, freq);
    return (int)exit_code;
}

static DWORD WINAPI stdin_relay_thread(LPVOID param) {
    (void)param;
    char line_buf[4096];
    int line_len = 0;
    char in_buf[256];

    while (!InterlockedCompareExchange(&g_child_done, 0, 0)) {
        int n = _read(0, in_buf, sizeof(in_buf));
        if (n <= 0) {
            break;
        }
        for (int i = 0; i < n; i++) {
            unsigned char ch = (unsigned char)in_buf[i];
            if (ch == 0x03) {
                write_raw_stdout("^C\r\n", 4);
                if (g_job != NULL) {
                    TerminateJobObject(g_job, 130);
                }
                return 0;
            }
            if (ch == 0x04) {
                if (g_stdin_write != INVALID_HANDLE_VALUE) {
                    CloseHandle(g_stdin_write);
                    g_stdin_write = INVALID_HANDLE_VALUE;
                }
                return 0;
            }
            if (ch == 0x7f || ch == '\b') {
                if (line_len > 0) {
                    line_len--;
                    write_raw_stdout("\x08 \x08", 3);
                }
                continue;
            }
            if (ch == '\r' || ch == '\n') {
                write_raw_stdout("\r\n", 2);
                if (line_len < (int)sizeof(line_buf) - 1) {
                    line_buf[line_len++] = '\n';
                } else {
                    line_buf[sizeof(line_buf) - 1] = '\n';
                }
                if (g_stdin_write != INVALID_HANDLE_VALUE) {
                    write_all_handle(g_stdin_write, line_buf, (DWORD)line_len);
                }
                line_len = 0;
                continue;
            }
            if (ch >= 0x20 || ch == '\t') {
                if (line_len < (int)sizeof(line_buf) - 2) {
                    line_buf[line_len++] = (char)ch;
                }
                write_raw_stdout((const char *)&ch, 1);
            }
        }
    }
    return 0;
}

static int run_binary_win(const char *bin_path, long compile_ms) {
    g_job = CreateJobObjectA(NULL, NULL);
    if (g_job != NULL) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli;
        ZeroMemory(&jeli, sizeof(jeli));
        jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(g_job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    }

    SECURITY_ATTRIBUTES sa;
    sa.nLength = sizeof(sa);
    sa.lpSecurityDescriptor = NULL;
    sa.bInheritHandle = TRUE;

    HANDLE hStdinRead = NULL, hStdinWrite = NULL;
    HANDLE hOutRead = NULL, hOutWrite = NULL;
    if (!CreatePipe(&hStdinRead, &hStdinWrite, &sa, 0) ||
        !CreatePipe(&hOutRead, &hOutWrite, &sa, 0)) {
        fprintf(stderr, "EXIT:run:-1:0\n");
        fflush(stderr);
        return 1;
    }
    SetHandleInformation(hStdinWrite, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(hOutRead, HANDLE_FLAG_INHERIT, 0);

    char cmdline[MAX_PATH + 8];
    snprintf(cmdline, sizeof(cmdline), "\"%s\"", bin_path);

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = hStdinRead;
    si.hStdOutput = hOutWrite;
    si.hStdError = hOutWrite;

    if (!CreateProcessA(NULL, cmdline, NULL, NULL, TRUE,
                        CREATE_SUSPENDED | CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
        CloseHandle(hStdinRead);
        CloseHandle(hStdinWrite);
        CloseHandle(hOutRead);
        CloseHandle(hOutWrite);
        if (g_job != NULL) CloseHandle(g_job);
        const char *msg = "\r\n\x1b[31mFailed to start compiled binary.\x1b[0m\r\n";
        write_raw_stdout(msg, (int)strlen(msg));
        fprintf(stderr, "EXIT:run:-1:0\n");
        fflush(stderr);
        return 1;
    }

    if (g_job != NULL) {
        AssignProcessToJobObject(g_job, pi.hProcess);
    }
    CloseHandle(hStdinRead);
    CloseHandle(hOutWrite);
    g_stdin_write = hStdinWrite;

    char start_banner[256];
    snprintf(start_banner, sizeof(start_banner),
             "\x1b[32mCompiled in %ld ms\x1b[0m \x1b[90m| running main.exe on local CPU\x1b[0m\r\n",
             compile_ms);
    write_raw_stdout(start_banner, (int)strlen(start_banner));

    fprintf(stderr, "STATUS:RUNNING:%ld\n", compile_ms);
    fflush(stderr);

    LARGE_INTEGER freq, t_start;
    QueryPerformanceFrequency(&freq);
    QueryPerformanceCounter(&t_start);

    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);

    HANDLE hStdinThread = CreateThread(NULL, 0, stdin_relay_thread, NULL, 0, NULL);

    char buf[4096];
    DWORD n = 0;
    int prev_cr = 0;
    while (ReadFile(hOutRead, buf, sizeof(buf), &n, NULL) && n > 0) {
        write_normalized_stdout(buf, (int)n, &prev_cr);
    }
    CloseHandle(hOutRead);

    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD raw_code = 0;
    GetExitCodeProcess(pi.hProcess, &raw_code);
    CloseHandle(pi.hProcess);

    InterlockedExchange(&g_child_done, 1);
    if (g_stdin_write != INVALID_HANDLE_VALUE) {
        CloseHandle(g_stdin_write);
        g_stdin_write = INVALID_HANDLE_VALUE;
    }
    if (g_job != NULL) {
        CloseHandle(g_job);
        g_job = NULL;
    }
    if (hStdinThread != NULL) {
        CloseHandle(hStdinThread);
    }

    long run_ms = elapsed_ms_since_qpc(t_start, freq);
    int exit_code = (int)raw_code;
    const char *color = (exit_code == 0) ? "32" : "33";
    char exit_msg[160];
    snprintf(exit_msg, sizeof(exit_msg),
             "\r\n\x1b[%smProcess exited with code %d (%ld ms)\x1b[0m\r\n",
             color, exit_code, run_ms);
    write_raw_stdout(exit_msg, (int)strlen(exit_msg));

    fprintf(stderr, "EXIT:run:%d:%ld\n", exit_code, run_ms);
    fflush(stderr);
    ExitProcess((UINT)exit_code);
}

int main(int argc, char *argv[]) {
    if (argc < 3) {
        fprintf(stderr, "Usage: %s <source.c> <output_bin> [cols] [rows]\n", argv[0]);
        return 2;
    }

    _setmode(0, _O_BINARY);
    _setmode(1, _O_BINARY);
    InitializeCriticalSection(&g_out_lock);
    SetConsoleCtrlHandler(console_ctrl_handler, TRUE);

    const char *src_path = argv[1];
    const char *bin_path = argv[2];

    long compile_ms = 0;
    int compile_rc = compile_c_source_win(src_path, bin_path, &compile_ms);
    if (compile_rc != 0) {
        char fail_msg[160];
        snprintf(fail_msg, sizeof(fail_msg),
                 "\r\n\x1b[31mCompilation failed (exit %d) in %ld ms\x1b[0m\r\n",
                 compile_rc, compile_ms);
        write_raw_stdout(fail_msg, (int)strlen(fail_msg));
        fprintf(stderr, "EXIT:compile:%d:%ld\n", compile_rc, compile_ms);
        fflush(stderr);
        return compile_rc;
    }

    return run_binary_win(bin_path, compile_ms);
}

#else

#define _POSIX_C_SOURCE 200809L
#define _XOPEN_SOURCE 600

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

static volatile pid_t g_child_pid = -1;
static volatile sig_atomic_t g_stop_requested = 0;

static void handle_stop_signal(int sig) {
    (void)sig;
    g_stop_requested = 1;
    pid_t pid = g_child_pid;
    if (pid > 0) {
        kill(-pid, SIGKILL);
    }
}

static long elapsed_ms_since(const struct timespec *start) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    long sec_diff = (long)(now.tv_sec - start->tv_sec);
    long nsec_diff = (long)(now.tv_nsec - start->tv_nsec);
    return sec_diff * 1000L + nsec_diff / 1000000L;
}

static void write_all(int fd, const char *buf, ssize_t len) {
    ssize_t sent = 0;
    while (sent < len) {
        ssize_t n = write(fd, buf + sent, (size_t)(len - sent));
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        sent += n;
    }
}

static void drain_pty_to_stdout(int master_fd) {
    char buf[4096];
    for (;;) {
        ssize_t n = read(master_fd, buf, sizeof(buf));
        if (n > 0) {
            write_all(STDOUT_FILENO, buf, n);
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
}

static int compile_c_source(const char *src_path, const char *bin_path, long *out_ms) {
    fprintf(stderr, "STATUS:COMPILING\n");
    fflush(stderr);

    printf("\x1b[90m$ gcc -Wall -Wextra -O2 main.c -o main -lm\x1b[0m\r\n");
    fflush(stdout);

    struct timespec t_start;
    clock_gettime(CLOCK_MONOTONIC, &t_start);

    pid_t pid = fork();
    if (pid < 0) {
        perror("fork compile");
        return -1;
    }

    if (pid == 0) {
        setpgid(0, 0);
        dup2(STDOUT_FILENO, STDERR_FILENO);
        execlp("gcc", "gcc", "-Wall", "-Wextra", "-O2", "-fdiagnostics-color=always",
               src_path, "-o", bin_path, "-lm", (char *)NULL);
        _exit(127);
    }

    g_child_pid = pid;
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno == EINTR) {
            if (g_stop_requested) {
                kill(-pid, SIGKILL);
            }
            continue;
        }
        break;
    }
    g_child_pid = -1;
    *out_ms = elapsed_ms_since(&t_start);

    if (WIFEXITED(status)) {
        return WEXITSTATUS(status);
    }
    if (WIFSIGNALED(status)) {
        return -WTERMSIG(status);
    }
    return 1;
}

static int run_binary_in_pty(const char *bin_path, int cols, int rows, long compile_ms) {
    int master_fd = posix_openpt(O_RDWR | O_NOCTTY);
    if (master_fd < 0 || grantpt(master_fd) != 0 || unlockpt(master_fd) != 0) {
        fprintf(stdout, "\r\n\x1b[31mFailed to allocate PTY device.\x1b[0m\r\n");
        fflush(stdout);
        if (master_fd >= 0) close(master_fd);
        fprintf(stderr, "EXIT:run:-1:0\n");
        fflush(stderr);
        return 1;
    }

    char *slave_name = ptsname(master_fd);
    int slave_fd = slave_name ? open(slave_name, O_RDWR | O_NOCTTY) : -1;
    if (slave_fd < 0) {
        fprintf(stdout, "\r\n\x1b[31mFailed to open PTY slave.\x1b[0m\r\n");
        fflush(stdout);
        close(master_fd);
        fprintf(stderr, "EXIT:run:-1:0\n");
        fflush(stderr);
        return 1;
    }

    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_col = (unsigned short)(cols < 20 ? 80 : (cols > 300 ? 300 : cols));
    ws.ws_row = (unsigned short)(rows < 5 ? 24 : (rows > 120 ? 120 : rows));
    ioctl(master_fd, TIOCSWINSZ, &ws);

    printf("\x1b[32mCompiled in %ld ms\x1b[0m \x1b[90m| running ./main on local CPU\x1b[0m\r\n",
           compile_ms);
    fflush(stdout);

    fprintf(stderr, "STATUS:RUNNING:%ld\n", compile_ms);
    fflush(stderr);

    struct timespec t_start;
    clock_gettime(CLOCK_MONOTONIC, &t_start);

    pid_t pid = fork();
    if (pid < 0) {
        close(slave_fd);
        close(master_fd);
        fprintf(stderr, "EXIT:run:-1:0\n");
        fflush(stderr);
        return 1;
    }

    if (pid == 0) {
        close(master_fd);
        setsid();
        ioctl(slave_fd, TIOCSCTTY, 0);
        dup2(slave_fd, STDIN_FILENO);
        dup2(slave_fd, STDOUT_FILENO);
        dup2(slave_fd, STDERR_FILENO);
        if (slave_fd > STDERR_FILENO) {
            close(slave_fd);
        }
        setenv("TERM", "xterm-256color", 1);
        execl(bin_path, "main", (char *)NULL);
        _exit(127);
    }

    close(slave_fd);
    g_child_pid = pid;

    int flags = fcntl(master_fd, F_GETFL, 0);
    if (flags >= 0) {
        fcntl(master_fd, F_SETFL, flags | O_NONBLOCK);
    }

    struct pollfd fds[2];
    fds[0].fd = STDIN_FILENO;
    fds[0].events = POLLIN;
    fds[1].fd = master_fd;
    fds[1].events = POLLIN;

    int status = 0;
    int reaped = 0;
    char buf[4096];

    while (!reaped) {
        if (g_stop_requested) {
            kill(-pid, SIGKILL);
            break;
        }

        int ready = poll(fds, 2, 100);
        if (ready < 0) {
            if (errno == EINTR) continue;
            break;
        }

        if (fds[0].fd >= 0 && (fds[0].revents & POLLIN)) {
            ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
            if (n > 0) {
                write_all(master_fd, buf, n);
            } else if (n == 0) {
                fds[0].fd = -1;
            }
        } else if (fds[0].fd >= 0 && (fds[0].revents & (POLLHUP | POLLERR))) {
            fds[0].fd = -1;
        }

        if (fds[1].revents & POLLIN) {
            for (;;) {
                ssize_t n = read(master_fd, buf, sizeof(buf));
                if (n > 0) {
                    write_all(STDOUT_FILENO, buf, n);
                } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                    break;
                } else {
                    break;
                }
            }
        }

        pid_t w = waitpid(pid, &status, WNOHANG);
        if (w == pid) {
            reaped = 1;
        } else if (fds[1].revents & (POLLHUP | POLLERR)) {
            if (waitpid(pid, &status, WNOHANG) == pid) {
                reaped = 1;
            }
        }
    }

    if (!reaped) {
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {
            if (g_stop_requested) {
                kill(-pid, SIGKILL);
            }
        }
    }
    g_child_pid = -1;

    struct timespec pause_ts = {0, 20000000L};
    nanosleep(&pause_ts, NULL);
    drain_pty_to_stdout(master_fd);
    close(master_fd);

    long run_ms = elapsed_ms_since(&t_start);
    int exit_code = 0;
    if (WIFEXITED(status)) {
        exit_code = WEXITSTATUS(status);
    } else if (WIFSIGNALED(status)) {
        exit_code = -WTERMSIG(status);
    }

    const char *color = (exit_code == 0) ? "32" : "33";
    printf("\r\n\x1b[%smProcess exited with code %d (%ld ms)\x1b[0m\r\n",
           color, exit_code, run_ms);
    fflush(stdout);

    fprintf(stderr, "EXIT:run:%d:%ld\n", exit_code, run_ms);
    fflush(stderr);
    return exit_code;
}

int main(int argc, char *argv[]) {
    if (argc < 3) {
        fprintf(stderr, "Usage: %s <source.c> <output_bin> [cols] [rows]\n", argv[0]);
        return 2;
    }

    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = handle_stop_signal;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);

    const char *src_path = argv[1];
    const char *bin_path = argv[2];
    int cols = (argc >= 4) ? atoi(argv[3]) : 80;
    int rows = (argc >= 5) ? atoi(argv[4]) : 24;

    long compile_ms = 0;
    int compile_rc = compile_c_source(src_path, bin_path, &compile_ms);
    if (g_stop_requested) {
        fprintf(stderr, "EXIT:compile:-1:%ld\n", compile_ms);
        fflush(stderr);
        return 1;
    }

    if (compile_rc != 0) {
        printf("\r\n\x1b[31mCompilation failed (exit %d) in %ld ms\x1b[0m\r\n",
               compile_rc, compile_ms);
        fflush(stdout);
        fprintf(stderr, "EXIT:compile:%d:%ld\n", compile_rc, compile_ms);
        fflush(stderr);
        return compile_rc;
    }

    return run_binary_in_pty(bin_path, cols, rows, compile_ms);
}

#endif
