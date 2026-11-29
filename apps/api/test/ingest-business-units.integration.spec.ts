import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { db } from "@crm/db";
import type { CompaniesService } from "../src/companies/companies.service";
import { IngestService } from "../src/ingest/ingest.service";

const SOURCE = "business-unit-isolation-test";
const ingest = new IngestService(db, {} as CompaniesService);

beforeEach(async () => {
	await db.sourceRecord.deleteMany({ where: { sourceSystem: SOURCE } });
});

afterAll(async () => {
	await db.sourceRecord.deleteMany({ where: { sourceSystem: SOURCE } });
});

describe("project-scoped lead ingestion", () => {
	it("rolls back a partially failed Sellbird batch", async () => {
		const signal = {
			source: "sellbird",
			sourceType: "prospect",
			sourceId: randomUUID(),
			tags: [],
			payload: {},
		};
		try {
			const result = await ingest.batch({
				project: "data-gear",
				signals: [
					signal,
					{ ...signal, sourceId: randomUUID(), observedAt: "invalid" },
				],
			});
			expect(result.accepted).toBe(0);
			expect(result.failed).toBe(2);
			expect(
				await db.sourceRecord.count({
					where: { sourceSystem: signal.source, sourceId: signal.sourceId },
				}),
			).toBe(0);
		} finally {
			await db.sourceRecord.deleteMany({
				where: { sourceSystem: signal.source, sourceId: signal.sourceId },
			});
		}
	});

	it("preserves CRM review data when a Sellbird signal is replayed", async () => {
		const signal = {
			project: "data-gear",
			source: "sellbird",
			sourceType: "prospect",
			sourceId: randomUUID(),
			tags: [],
			payload: { company: "Original company" },
		};
		try {
			const deliveries = await Promise.all([
				ingest.signal(signal),
				ingest.signal(signal),
			]);
			const [first, second] = deliveries;
			expect(first.sourceRecordId).toBe(second.sourceRecordId);
			expect(
				deliveries.filter((delivery) => delivery.deduplicated),
			).toHaveLength(1);

			await db.sourceRecord.update({
				where: { id: first.sourceRecordId },
				data: { payload: { qualification: "reviewed" } },
			});
			const replay = await ingest.signal({
				...signal,
				payload: { company: "Changed company" },
			});
			expect(replay.deduplicated).toBe(true);
			const saved = await db.sourceRecord.findUniqueOrThrow({
				where: { id: replay.sourceRecordId },
			});
			expect(saved.payload).toEqual({ qualification: "reviewed" });
		} finally {
			await db.sourceRecord.deleteMany({
				where: { sourceSystem: signal.source, sourceId: signal.sourceId },
			});
		}
	});

	it("keeps the same external lead separate across business units", async () => {
		const common = {
			source: SOURCE,
			sourceType: "lead",
			sourceId: "same-external-id",
			entity: "Example Buyer",
			tags: [],
			payload: { company: "Example Buyer" },
		};

		const dataGear = await ingest.signal({ ...common, project: "data-gear" });
		const partWall = await ingest.signal({ ...common, project: "partwall" });

		expect(dataGear.sourceRecordId).not.toBe(partWall.sourceRecordId);
		expect(dataGear.deduplicated).toBe(false);
		expect(partWall.deduplicated).toBe(false);

		const repeated = await ingest.signal({ ...common, project: "data-gear" });
		expect(repeated.sourceRecordId).toBe(dataGear.sourceRecordId);
		expect(repeated.deduplicated).toBe(true);
	});

	it("returns per-record outcomes for a project batch", async () => {
		const result = await ingest.batch({
			project: "516labs",
			signals: [
				{
					source: SOURCE,
					sourceType: "lead",
					sourceId: "batch-1",
					entity: "Buyer One",
					payload: {},
					tags: [],
				},
				{
					source: SOURCE,
					sourceType: "lead",
					sourceId: "batch-2",
					entity: "Buyer Two",
					payload: {},
					tags: [],
				},
			],
		});

		expect(result.accepted).toBe(2);
		expect(result.failed).toBe(0);
		expect(result.deduplicated).toBe(0);
	});
});
