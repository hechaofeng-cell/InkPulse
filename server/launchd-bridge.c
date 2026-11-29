#include <errno.h>
#include <fcntl.h>
#include <launch.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/*
 * Lightweight macOS launchd socket-activation bridge.
 * Woken on-demand by launchd ONLY when WPS (or browser) connects to 127.0.0.1:38890.
 * Zero processes run at login/boot until WPS actually starts.
 */
int main(int argc, char *argv[]) {
  if (argc < 3) {
    fprintf(stderr, "Usage: %s <node_bin> <server_script>\n", argv[0]);
    return 2;
  }

  int *fds = NULL;
  size_t cnt = 0;
  int err = launch_activate_socket("Listeners", &fds, &cnt);
  if (err != 0 || cnt == 0 || fds == NULL) {
    fprintf(stderr, "[launchd-bridge] launch_activate_socket failed: %s (err=%d, cnt=%zu)\n",
            strerror(err), err, cnt);
    return 1;
  }

  int listen_fd = fds[0];
  /* Close any extra sockets if launchd returned both IPv4 & IPv6 listeners */
  for (size_t i = 1; i < cnt; i++) {
    close(fds[i]);
  }
  free(fds);

  /* Ensure the listening socket survives execv() into Node.js */
  int flags = fcntl(listen_fd, F_GETFD);
  if (flags != -1) {
    fcntl(listen_fd, F_SETFD, flags & ~FD_CLOEXEC);
  }

  /* Ensure non-blocking mode for libuv */
  int fl = fcntl(listen_fd, F_GETFL);
  if (fl != -1) {
    fcntl(listen_fd, F_SETFL, fl | O_NONBLOCK);
  }

  char fd_buf[32];
  snprintf(fd_buf, sizeof(fd_buf), "%d", listen_fd);
  setenv("WPS_AI_LISTEN_FD", fd_buf, 1);
  setenv("WPS_AI_ON_DEMAND", "1", 1);

  char *node_argv[] = { argv[1], argv[2], NULL };
  execv(argv[1], node_argv);

  fprintf(stderr, "[launchd-bridge] execv(%s) failed: %s\n", argv[1], strerror(errno));
  return 127;
}
