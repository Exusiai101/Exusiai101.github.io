import { getCollection, type CollectionEntry } from "astro:content";

export type Post = CollectionEntry<"blog">;

// The Pages workflow passes --base at build time, with or without a trailing
// slash, so normalise before appending anything to it.
const base = import.meta.env.BASE_URL.replace(/\/$/, "");

export const blogPath = `${base}/blog/`;
export const rssPath = `${base}/rss.xml`;
export const postPath = (post: Post) => `${blogPath}${post.id}/`;

/* Newest first. Drafts show up under `npm run dev` and never in a build. */
export async function getPosts() {
	const posts = await getCollection(
		"blog",
		({ data }) => import.meta.env.DEV || !data.draft,
	);
	return posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

// Frontmatter dates parse as UTC midnight; format in UTC so they do not slip a
// day on machines west of Greenwich.
export const formatDate = (date: Date, withYear = true) =>
	date.toLocaleDateString("en-AU", {
		day: "2-digit",
		month: "short",
		year: withYear ? "numeric" : undefined,
		timeZone: "UTC",
	});

export const readingMinutes = (post: Post) =>
	Math.max(1, Math.round((post.body ?? "").split(/\s+/).length / 220));
