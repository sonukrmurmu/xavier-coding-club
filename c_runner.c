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
