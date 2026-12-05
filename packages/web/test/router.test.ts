import { describe, expect, it } from "vitest";
import {
  graphActivity,
  parseAddress,
  parseUrl,
  routeNodeId,
  urlOf,
  type Route,
} from "../src/lib/router.ts";
import { parseRepo } from "../src/lib/repo.ts";

const REPO = { owner: "alice", name: "wiki" };

describe("routes", () => {
  const routes: Route[] = [
    { name: "root" },
    { name: "node", id: "01ABC" },
    { name: "node", id: "01ABC", section: "origins/lilitu" },
    { name: "edit", id: "01ABC" },
    { name: "new", parentId: "01ABC", type: "flashcard" },
    { name: "new", parentId: "01ABC", type: "knowledge" },
    { name: "new", parentId: "virtual:library", type: "source" },
    { name: "new", parentId: "virtual:library", type: "source", category: "01CAT" },
    { name: "extract", id: "01ABC", discussion: "discussions/2026-01-01-1000-x.md" },
    { name: "extract", discussion: "discussions/2026-01-01-1000-x.md" },
    { name: "extract" },
    { name: "extract", id: "01ABC", index: "origins/lilitu" },
    { name: "extract", id: "01ABC", index: "." },
    { name: "quiz", id: "01ABC" },
    { name: "quiz", id: "01SRC", section: "origins/lilitu" },
    { name: "discussion", path: "discussions/2026-01-01-1000-x.md" },
    { name: "discussion", about: "01ABC" },
    { name: "discussion", about: "01ABC", kind: "note" },
    { name: "discussion", kind: "note" },
    { name: "discussion" },
    { name: "discussions" },
    { name: "discussions", kind: "quiz", q: "moon" },
    { name: "discussions", category: "01CAT" },
    { name: "library", kind: "book", q: "Descartes" },
    { name: "library", category: "unfiled" },
    { name: "ask", id: "01ABC" },
    { name: "root", open: "/n/01ABC/edit" },
    { name: "root", open: "/search?q=black moon & co" },
    { name: "root", at: "01ABC", open: "/n/01ABC/new?type=knowledge" },
    { name: "root", open: "/library" },
    { name: "root", at: "sources:01CAT~01SRC#a/b" },
    { name: "root", at: "proposal:01SRC#a/b@2" },
    { name: "root", at: "01ABC" },
    { name: "root", at: "message:discussions/x/index.md#01MSG" },
    { name: "root", at: "answer:01CARD#2" },
    { name: "root", at: "01SRC#origins/lilitu" },
    { name: "root", at: "discussion:discussions/2026-01-01-1000-x.md", open: "/n/01ABC/quiz" },
    { name: "root", at: "discussions:01CAT" },
    { name: "dashboard" },
    { name: "search", q: "black moon" },
    { name: "settings" },
    { name: "changes" },
    { name: "summaries", id: "01ABC" },
    { name: "tasks" },
    { name: "new-wiki" },
  ];
  it.each(routes)("round trip %o", (route) => {
    expect(parseUrl(urlOf(REPO, route))).toEqual(route);
  });

  it("carries the view and its parameters in those of the address, after the repository", () => {
    expect(urlOf(REPO, { name: "root" })).toBe("?repo=alice/wiki");
    expect(urlOf(REPO, { name: "node", id: "01ABC" })).toBe("?repo=alice/wiki&view=/n/01ABC");
    expect(urlOf(REPO, { name: "node", id: "01SRC", section: "a/b" })).toBe(
      "?repo=alice/wiki&view=/n/01SRC&s=a%2Fb",
    );
    expect(urlOf(REPO, { name: "library", kind: "book", q: "Descartes" })).toBe(
      "?repo=alice/wiki&view=/library&kind=book&q=Descartes",
    );
    expect(urlOf(null, { name: "new-wiki" })).toBe("?view=/new-wiki");
    expect(parseUrl("?repo=alice/wiki&view=/unknown")).toEqual({ name: "not-found" });
    expect(parseUrl("?repo=alice/wiki")).toEqual({ name: "root" });
  });

  it("reads the addresses of an earlier version, after a #", () => {
    expect(parseAddress("#/n/01ABC/edit")).toEqual({ name: "edit", id: "01ABC" });
    expect(parseAddress("#/library?kind=book")).toEqual({ name: "library", kind: "book" });
    expect(parseAddress("#/")).toEqual({ name: "root" });
  });

  it("carries the activity open over the graph, its address readable", () => {
    expect(urlOf(REPO, { name: "root", open: "/n/01ABC/edit" })).toBe(
      "?repo=alice/wiki&open=/n/01ABC/edit",
    );
    expect(graphActivity(parseUrl("?repo=alice/wiki&open=/n/01ABC/quiz"))).toEqual({
      name: "quiz",
      id: "01ABC",
    });
    expect(
      graphActivity(parseUrl("?repo=alice/wiki&view=/graph&root=01CAT&open=/search%3Fq%3Dmoon")),
    ).toEqual({
      name: "search",
      q: "moon",
    });
    // Neither a graph nor an unknown address.
    expect(graphActivity({ name: "root", open: "/graph?root=01CAT" })).toBeNull();
    expect(graphActivity({ name: "root", open: "/unknown" })).toBeNull();
    expect(graphActivity({ name: "root" })).toBeNull();
    // The page it is about.
    expect(routeNodeId({ name: "root", open: "/n/01ABC/edit" })).toBe("01ABC");
    expect(routeNodeId({ name: "root", open: "/library" })).toBeUndefined();
    expect(routeNodeId({ name: "root", open: "/n/01ABC/discuss" })).toBe("01ABC");
  });

  it("carries the active card and the page open, readable", () => {
    expect(
      urlOf(REPO, { name: "root", at: "01SRC#origins/lilitu", open: "/n/01SRC?s=origins" }),
    ).toBe("?repo=alice/wiki&at=01SRC%23origins/lilitu&open=/n/01SRC%3Fs%3Dorigins");
    expect(urlOf(REPO, { name: "root", at: "discussion:discussions/x.md" })).toBe(
      "?repo=alice/wiki&at=discussion:discussions/x.md",
    );
    // A graph of a branch, of an earlier version: the graph, that branch active.
    expect(parseUrl("?repo=alice/wiki&view=/graph&root=01CAT")).toEqual({
      name: "root",
      at: "01CAT",
    });
    expect(parseUrl("?repo=alice/wiki&view=/graph&root=01CAT&at=01ABC")).toEqual({
      name: "root",
      at: "01ABC",
    });
    // The page it is about: that of the activity, else of the active card.
    expect(routeNodeId({ name: "root", at: "01SRC#a/b" })).toBe("01SRC");
    expect(routeNodeId({ name: "root", at: "01ABC", open: "/library" })).toBe("01ABC");
    expect(routeNodeId({ name: "root", at: "discussion:x.md" })).toBeUndefined();
    expect(routeNodeId({ name: "root", at: "sources:01CAT~01SRC#a/b" })).toBe("01SRC");
    expect(routeNodeId({ name: "root", at: "proposal:01SRC#a@0" })).toBe("01SRC");
    expect(routeNodeId({ name: "root", at: "discussions:01CAT" })).toBeUndefined();
    // An answer to a flashcard: the flashcard.
    expect(routeNodeId({ name: "root", at: "answer:01CARD#0" })).toBe("01CARD");
  });

  it("unknown route", () => {
    expect(parseAddress("/unknown")).toEqual({ name: "not-found" });
  });
});

describe("repositories", () => {
  it("accepts owner/name, a GitHub URL or an app URL", () => {
    expect(parseRepo("alice/wiki")).toEqual({ owner: "alice", name: "wiki" });
    expect(parseRepo("https://github.com/alice/wiki.git")).toEqual({
      owner: "alice",
      name: "wiki",
    });
    expect(parseRepo("https://openeugenia.github.io/eugenia/?repo=alice/wiki#/")).toEqual({
      owner: "alice",
      name: "wiki",
    });
    expect(parseRepo("alice")).toBeNull();
    expect(parseRepo("a/b/c")).toBeNull();
  });
});
