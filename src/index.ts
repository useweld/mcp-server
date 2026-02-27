#!/usr/bin/env node

/**
 * Weld MCP Server
 *
 * Exposes Weld's web scraping API as MCP tools so that any MCP-compatible
 * AI agent (Claude Desktop, Claude Code, OpenClaw, etc.) can scrape social
 * platforms programmatically.
 *
 * Usage:
 *   WELD_API_KEY=weld_... WELD_BASE_URL=https://your-backend.convex.cloud npx @useweld/mcp-server
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const WELD_API_KEY = process.env.WELD_API_KEY;
const WELD_BASE_URL = (
	process.env.WELD_BASE_URL ?? "https://your-backend.convex.cloud"
).replace(/\/$/, "");

if (!WELD_API_KEY) {
	console.error(
		"Error: WELD_API_KEY environment variable is required.\n" +
			"Get your API key from the Weld dashboard → Settings → API Keys."
	);
	process.exit(1);
}

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------

async function weldFetch<T>(
	path: string,
	options: { method?: string; body?: unknown } = {}
): Promise<T> {
	const url = `${WELD_BASE_URL}${path}`;
	const response = await fetch(url, {
		method: options.method ?? "GET",
		headers: {
			Authorization: `Bearer ${WELD_API_KEY}`,
			"Content-Type": "application/json",
		},
		body: options.body ? JSON.stringify(options.body) : undefined,
	});

	if (!response.ok) {
		const error = await response.json().catch(() => ({}));
		const message =
			(error as { error?: string }).error ??
			`HTTP ${response.status}: ${response.statusText}`;
		throw new Error(message);
	}

	return response.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------

const server = new McpServer({
	name: "weld",
	version: "0.1.0",
});

// -- Tool: list_scrapers ----------------------------------------------------

server.tool(
	"list_scrapers",
	"List all available Weld scrapers. Returns scraper slugs, platforms, descriptions, credit costs, and output fields. Call this first to discover what data you can extract.",
	{},
	async () => {
		const data = await weldFetch<{
			scrapers: Array<{
				slug: string;
				name: string;
				platform: string;
				description: string;
				creditCost: number;
				outputFields: string[];
				category: string;
			}>;
		}>("/api/scrapers");

		return {
			content: [
				{ type: "text" as const, text: JSON.stringify(data.scrapers, null, 2) },
			],
		};
	}
);

// -- Tool: create_job -------------------------------------------------------

server.tool(
	"create_scrape_job",
	"Create a new web scraping job. Provide a scraper slug (from list_scrapers) and an array of input objects. Each input typically has a 'url' field. Returns the job ID and credits reserved. The job runs asynchronously — use get_job to check status.",
	{
		scraper_id: z
			.string()
			.describe(
				"Scraper slug, e.g. 'linkedin-profiles', 'instagram-posts'. Get available slugs from list_scrapers."
			),
		inputs: z
			.array(z.record(z.string(), z.string()))
			.min(1)
			.max(1000)
			.describe(
				"Array of input objects. Most scrapers take {url: '...'}, but some accept {keyword: '...'} or {location: '...', keyword: '...'}."
			),
		name: z
			.string()
			.optional()
			.describe("Optional human-readable name for this job."),
	},
	async ({ scraper_id, inputs, name }) => {
		const data = await weldFetch<{
			jobId: string;
			creditsReserved: number;
		}>("/api/jobs/create", {
			method: "POST",
			body: { scraperId: scraper_id, inputs, name },
		});

		return {
			content: [
				{
					type: "text" as const,
					text: `Job created successfully.\n\nJob ID: ${data.jobId}\nCredits reserved: ${data.creditsReserved}\n\nUse get_job with this job ID to check when results are ready.`,
				},
			],
		};
	}
);

// -- Tool: get_job ----------------------------------------------------------

server.tool(
	"get_job",
	"Get the status and details of a scrape job. Use this to check if a job is complete before fetching results. Status values: pending, processing, completed, partial, failed.",
	{
		job_id: z.string().describe("The job ID returned by create_scrape_job."),
	},
	async ({ job_id }) => {
		const data = await weldFetch<{ job: Record<string, unknown> }>(
			`/api/jobs/get?jobId=${encodeURIComponent(job_id)}`
		);

		return {
			content: [
				{ type: "text" as const, text: JSON.stringify(data.job, null, 2) },
			],
		};
	}
);

// -- Tool: list_jobs --------------------------------------------------------

server.tool(
	"list_jobs",
	"List your recent scrape jobs. Optionally filter by status. Returns job summaries with IDs, status, and scraper info.",
	{
		status: z
			.enum(["pending", "processing", "completed", "partial", "failed"])
			.optional()
			.describe("Filter jobs by status."),
		limit: z
			.number()
			.int()
			.min(1)
			.max(100)
			.optional()
			.describe("Max number of jobs to return (default 50, max 100)."),
	},
	async ({ status, limit }) => {
		const params = new URLSearchParams();
		if (status) params.set("status", status);
		if (limit) params.set("limit", String(limit));

		const query = params.toString();
		const data = await weldFetch<{ jobs: Array<Record<string, unknown>> }>(
			`/api/jobs${query ? `?${query}` : ""}`
		);

		return {
			content: [
				{ type: "text" as const, text: JSON.stringify(data.jobs, null, 2) },
			],
		};
	}
);

// -- Tool: get_job_results --------------------------------------------------

server.tool(
	"get_job_results",
	"Fetch the scraped data results from a completed job. Returns an array of result objects with the extracted data. Only call this after get_job shows status 'completed' or 'partial'.",
	{
		job_id: z.string().describe("The job ID to fetch results for."),
		limit: z
			.number()
			.int()
			.min(1)
			.max(100)
			.optional()
			.describe("Max results to return (default 100)."),
	},
	async ({ job_id, limit }) => {
		const params = new URLSearchParams({ jobId: job_id });
		if (limit) params.set("limit", String(limit));

		const data = await weldFetch<{
			results: Array<Record<string, unknown>>;
			total: number;
		}>(`/api/jobs/results?${params.toString()}`);

		return {
			content: [
				{
					type: "text" as const,
					text: `${data.total} total results. Showing ${data.results.length}:\n\n${JSON.stringify(data.results, null, 2)}`,
				},
			],
		};
	}
);

// -- Tool: cancel_job -------------------------------------------------------

server.tool(
	"cancel_job",
	"Cancel a pending or processing scrape job. Credits will be refunded. Cannot cancel completed or failed jobs.",
	{
		job_id: z.string().describe("The job ID to cancel."),
	},
	async ({ job_id }) => {
		await weldFetch("/api/jobs/cancel", {
			method: "POST",
			body: { jobId: job_id },
		});

		return {
			content: [
				{
					type: "text" as const,
					text: `Job ${job_id} has been cancelled. Reserved credits will be refunded.`,
				},
			],
		};
	}
);

// -- Tool: get_credit_balance -----------------------------------------------

server.tool(
	"get_credit_balance",
	"Check your current Weld credit balance. Credits are consumed when scrape jobs complete. Use this to verify you have enough credits before creating a job.",
	{},
	async () => {
		const data = await weldFetch<{
			credits: number;
			totalCreditsPurchased: number;
			totalCreditsUsed: number;
		}>("/api/credits/balance");

		return {
			content: [
				{
					type: "text" as const,
					text: `Credit Balance:\n  Available: ${data.credits}\n  Total purchased: ${data.totalCreditsPurchased}\n  Total used: ${data.totalCreditsUsed}`,
				},
			],
		};
	}
);

// -- Tool: get_credit_transactions ------------------------------------------

server.tool(
	"get_credit_transactions",
	"View your credit transaction history (purchases, deductions, refunds).",
	{
		limit: z
			.number()
			.int()
			.min(1)
			.max(100)
			.optional()
			.describe("Max transactions to return (default 50)."),
	},
	async ({ limit }) => {
		const params = new URLSearchParams();
		if (limit) params.set("limit", String(limit));

		const query = params.toString();
		const data = await weldFetch<{
			transactions: Array<Record<string, unknown>>;
		}>(`/api/credits/transactions${query ? `?${query}` : ""}`);

		return {
			content: [
				{
					type: "text" as const,
					text: JSON.stringify(data.transactions, null, 2),
				},
			],
		};
	}
);

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main() {
	const transport = new StdioServerTransport();
	await server.connect(transport);
}

main().catch((error) => {
	console.error("Failed to start Weld MCP server:", error);
	process.exit(1);
});
