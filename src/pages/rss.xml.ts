import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { blog, profile } from "../data/profile";
import { getPosts, postPath } from "../lib/posts";

export async function GET(context: APIContext) {
	return rss({
		title: `${blog.title}, ${profile.name}`,
		description: blog.intro,
		site: new URL(import.meta.env.BASE_URL, context.site),
		items: (await getPosts()).map((post) => ({
			title: post.data.title,
			description: post.data.summary,
			pubDate: post.data.date,
			link: postPath(post),
		})),
	});
}
