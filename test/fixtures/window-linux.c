// Opens a GLX window, draws for argv[1] seconds and reports what it ran on.
#include <GL/glx.h>
#include <X11/Xlib.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/utsname.h>
#include <time.h>
int main(int argc, char **argv) {
  int seconds = argc > 1 ? atoi(argv[1]) : 15;
  struct utsname u; uname(&u);
  FILE *report = fopen("report.txt", "w");
  if (!report) { perror("report.txt"); return 2; }
  fprintf(report, "started machine=%s appid=%s\n", u.machine, getenv("SteamAppId") ? getenv("SteamAppId") : "-"); fflush(report);
  Display *d = XOpenDisplay(NULL);
  if (!d) { fprintf(report, "no display\n"); return 3; }
  int attributes[] = {GLX_RGBA, GLX_DOUBLEBUFFER, GLX_DEPTH_SIZE, 16, None};
  XVisualInfo *v = glXChooseVisual(d, DefaultScreen(d), attributes);
  if (!v) { fprintf(report, "no GLX visual\n"); return 4; }
  XSetWindowAttributes a = {.colormap = XCreateColormap(d, DefaultRootWindow(d), v->visual, AllocNone), .event_mask = KeyPressMask};
  Window w = XCreateWindow(d, DefaultRootWindow(d), 0, 0, 1280, 720, 0, v->depth, InputOutput, v->visual, CWColormap | CWEventMask, &a);
  XStoreName(d, w, "itch-frame Linux test"); XMapWindow(d, w);
  GLXContext c = glXCreateContext(d, v, NULL, True);
  if (!c || !glXMakeCurrent(d, w, c)) { fprintf(report, "no GL context\n"); return 5; }
  fprintf(report, "renderer=%s\nversion=%s\n", glGetString(GL_RENDERER), glGetString(GL_VERSION)); fflush(report);
  time_t end = time(NULL) + seconds; long frames = 0;
  while (time(NULL) < end) {
    float t = (frames % 240) / 240.0f;
    glClearColor(0.1f, 0.25f + t / 2, 0.45f, 1); glClear(GL_COLOR_BUFFER_BIT);
    glRotatef(1, 0, 0, 1);
    glBegin(GL_TRIANGLES); glColor3f(1, .4f, .4f); glVertex2f(-.6f, -.5f); glColor3f(1, 1, .5f); glVertex2f(.6f, -.5f); glColor3f(1, 1, 1); glVertex2f(0, .6f); glEnd();
    glXSwapBuffers(d, w); frames++;
  }
  fprintf(report, "done frames=%ld\n", frames); fclose(report);
  return 0;
}
