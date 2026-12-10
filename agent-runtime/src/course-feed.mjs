// Pushes "your courses changed" to the learner's open pages, so the sidebar
// reloads its course list only when a course was added, renamed or removed.
// Rails posts notify() when such a change commits. The event carries no data:
// the page reloads the list from Canvas with its own session.
export function createCourseFeed({ webUrl = "http://127.0.0.1:3939" } = {}) {
  const clients = new Set();
  const web = new URL(webUrl);
  // The pages are served by Canvas on either loopback name.
  const origins = new Set(["localhost", "127.0.0.1"].map((host) => `${web.protocol}//${host}${web.port ? `:${web.port}` : ""}`));

  return {
    allows(origin) {
      return !origin || origins.has(origin);
    },

    subscribe(req, res) {
      const origin = req.headers.origin;
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
        ...(origin ? { "access-control-allow-origin": origin, vary: "origin" } : {}),
      });
      res.write(": open\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
    },

    notify() {
      for (const res of clients) res.write("event: courses\ndata: {}\n\n");
      return clients.size;
    },
  };
}
