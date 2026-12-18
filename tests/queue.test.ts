import { describe,expect,it } from "vitest";
import { enqueueJob,claimJob,completeJob } from "../server/queue";

describe("persistent background queue",()=>{
  it("deduplicates jobs by stable key and completes claims",()=>{
    const dedupe="test-queue-"+crypto.randomUUID();
    const first=enqueueJob("memory_consolidation",{worldId:"world-a"},dedupe);
    const second=enqueueJob("memory_consolidation",{worldId:"world-b"},dedupe);
    expect(first?.id).toBe(second?.id);
    const claimed=claimJob();
    expect(claimed).not.toBeNull();
    if(claimed) completeJob(claimed.id);
  });
});
