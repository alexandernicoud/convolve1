import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { CANONICAL_ALIASES, OG_IMAGE, OG_IMAGE_ALT, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH, PUBLIC_ROUTES, SITE_NAME, SITE_URL, routeMeta } from "@/lib/seoRoutes";

function upsert(selector: string, create: () => HTMLElement, attr: string, value: string) {
  let el = document.head.querySelector<HTMLElement>(selector);
  if (!el) {
    el = create();
    document.head.appendChild(el);
  }
  el.setAttribute(attr, value);
}

function meta(key: "name" | "property", id: string, content: string) {
  upsert(`meta[${key}="${id}"]`, () => {
    const m = document.createElement("meta");
    m.setAttribute(key, id);
    return m;
  }, "content", content);
}

function canonical(href: string) {
  upsert('link[rel="canonical"]', () => {
    const l = document.createElement("link");
    l.setAttribute("rel", "canonical");
    return l;
  }, "href", href);
}

/** Title, description, canonical, social tags and robots for the current route. Only public
 * marketing and legal pages are indexable; everything else (app, account, 404) is noindex. */
export function RouteSeo() {
  const { pathname } = useLocation();
  useEffect(() => {
    const route = routeMeta(pathname);
    const home = PUBLIC_ROUTES[0];
    meta("name", "robots", route ? "index, follow" : "noindex");
    const alias = CANONICAL_ALIASES[pathname.replace(/\/+$/, "")];
    if (!route) {
      if (!document.title || document.title === home.title) document.title = SITE_NAME;
      if (alias) canonical(`${SITE_URL}${alias}`);
      else document.head.querySelector('link[rel="canonical"]')?.remove();
      return;
    }
    const url = `${SITE_URL}${route.path === "/" ? "/" : route.path}`;
    document.title = route.title;
    meta("name", "description", route.description);
    canonical(url);
    meta("property", "og:title", route.title);
    meta("property", "og:description", route.description);
    meta("property", "og:url", url);
    meta("property", "og:image", OG_IMAGE);
    meta("property", "og:image:secure_url", OG_IMAGE);
    meta("property", "og:image:width", OG_IMAGE_WIDTH);
    meta("property", "og:image:height", OG_IMAGE_HEIGHT);
    meta("property", "og:image:alt", OG_IMAGE_ALT);
    meta("name", "twitter:title", route.title);
    meta("name", "twitter:description", route.description);
    meta("name", "twitter:image", OG_IMAGE);
    meta("name", "twitter:image:alt", OG_IMAGE_ALT);
  }, [pathname]);
  return null;
}
