# Comodel: Findings, Risks and Things to Address

Dec 2, 2026 · @Andrei

## Summary

Comodel is a useful product in a category people already pay for, and it can become a solid small business. Its biggest problems are being found and showing what makes it different, not the product itself.

We already have two real differences: **free real-time collaboration** and **git-style version diffs with migration generation**. The homepage doesn't lead with either, and the site has almost no search presence. The biggest long-term risks are a free open-source competitor (ChartDB) and AI tools that design schemas directly.

This is an outside view, based on the public homepage, competitors' pricing pages and market research, not on usage data.

## What's working

- **Demand is proven.** [dbdiagram.io](https://www.holistics.io/blog/a-database-diagram-designer-built-for-developers-and-analysts/) began as an intern project and reached 200,000 users with no marketing budget. Developers search for and share these tools.
- **Free collaboration beats competitors.** [drawSQL](https://drawsql.app/pricing) and [ChartDB](https://chartdb.io/pricing) charge $59+/month for live editing, and [dbdiagram.io](https://dbdiagram.io/pricing)'s free plan allows 1 editor.
- **Git-style diffs and migrations.** Comparing any two versions and generating the PostgreSQL migration between them goes further than competitors' changelogs and history.
- **Growth through sharing.** Every shared link shows Comodel to new people, and the planned pricing (one payer, up to 5 free guests) makes the most of that.
- **Sticky once adopted.** A team's data model and its history are a hassle to move elsewhere.
- **Solid technical basics.** The homepage is server-rendered, has a clear title, a canonical URL and complete social preview tags, and AI crawlers can reach it.

## Risks and drawbacks

The two most urgent risks are fixable within weeks: the homepage hides our differences, and search engines barely know we exist.

| Risk | Why it matters | What to do |
| --- | --- | --- |
| Homepage hides what makes us different | The headline "Design your data model together, live." fits every competitor. Free collab only appears under pricing, and diffs sit in a feature list. Visitors from dbdiagram.io see nothing new. | Lead the H1 and first screen with free live collaboration and git-style diffs plus migrations. |
| Almost no search presence | The sitemap lists one page, a brand search didn't find the site, and there's no structured data. | Run the SEO fixes from the audit, register with Google Search Console and Bing, and add landing and comparison pages. |
| Free open-source rival | [ChartDB](https://dev.co/databases/open-source/chartdb) is open source and self-hostable, with about 22.6k GitHub stars. Developers who won't pay can run it themselves. | Compete on what self-hosting can't give easily: live collaboration, hosted history and zero setup. |
| AI may make diagram tools less needed | [AI schema generators](https://startuptalky.com/best-ai-schema-generators/) turn plain text into schemas and SQL, and developers ask Claude or Cursor directly. | Become the shared, versioned source of truth that both people and AI edit, e.g. through an MCP server. |
| Low revenue per customer | One payer covers up to 6 people at €9. 1,000 paying users is about €108k a year, and freemium tools often convert only 2–5% (rule of thumb), so that needs 20,000–50,000 active free users. | Test a higher Pro price (€12–15), and add a Team plan later for bigger teams. |
| Occasional use, so churn | Schema work is heavy at the start of a project, then rare. Paying users may cancel between projects. | Make diffs, migrations and reviews part of regular work, not just initial design. |
| Crowded market | dbdiagram.io has years of SEO and brand recognition; drawSQL and ChartDB are established. | Win one niche first, e.g. Postgres teams at startups, or universities teaching databases. |

## Things to address

Start with messaging and SEO: they're quick, cheap, and every later step depends on people finding us.

**Now (next 2 weeks)**

- [ ] Rewrite the homepage H1 and first screen around free live collaboration and git-style diffs plus migrations.
- [ ] Add structured data (SoftwareApplication, Organization, WebSite), alt text, and a keyword-rich title.
- [ ] Register in Google Search Console and Bing Webmaster Tools, and submit the sitemap.
- [ ] Add noindex to the login page, lastmod dates to the sitemap, and an llms.txt file.
- [ ] Get listed on Product Hunt and AlternativeTo (as an alternative to dbdiagram.io, drawSQL and ChartDB).

**Next (this quarter)**

- [ ] Build landing pages: "dbdiagram.io alternative", "SQL to ER diagram", "PostgreSQL schema designer", "DBML editor".
- [ ] Publish a template gallery (e.g. SaaS multi-tenant, e-commerce) that ranks on Google and opens in the editor.
- [ ] Post disclosed build stories on Reddit (r/SideProject, r/webdev, r/PostgreSQL), checking each post against the subreddit's rules.
- [ ] Settle pricing (see the pricing proposal) and announce the end of the beta with 30 days' notice.
- [ ] Add analytics, if not already in place, to track signups, invites and upgrades.

**Later (bets to decide on)**

- [ ] Decide on the AI angle: an MCP server so Claude and Cursor can read and edit Comodel models.
- [ ] Make reviews of schema changes part of everyday work, like CRs for the database.
- [ ] Pick one niche to win first.

## Open questions

- Can free users invite collaborators, or only Pro owners? If only Pro, the homepage can't promise "free collaboration".
- What is the `/mcp` path blocked in robots.txt? If it's an MCP server, it's our strongest answer to the AI risk.
- How many active users and shared models do we have? This sets realistic revenue targets.

## Sources

- [dbdiagram.io pricing](https://dbdiagram.io/pricing)
- [drawSQL pricing](https://drawsql.app/pricing)
- [ChartDB pricing](https://chartdb.io/pricing)
- [ChartDB on GitHub (dev.co summary)](https://dev.co/databases/open-source/chartdb)
- [How dbdiagram.io reached 200,000 users (Holistics)](https://www.holistics.io/blog/a-database-diagram-designer-built-for-developers-and-analysts/)
- [AI schema generators in 2026 (StartupTalky)](https://startuptalky.com/best-ai-schema-generators/)
- [Comodel homepage](https://comodel.app)
