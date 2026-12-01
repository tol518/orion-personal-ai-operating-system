import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { documentLayout } from "./cv-layout.js";
import { githubProjects } from "./github-projects.js";
import { tailorCv } from "./cv-tailoring.js";

const cv = { version: 2, content: "Summary\nProjects\n  • Developed a public transit mapping application.", sourceFormat: "text" };
const repo = { name: "candidate/transit", url: "https://github.com/candidate/transit" };
const letter = "Dear hiring team,\n\nMy transit mapping project is relevant to the mapping engineer role.";
function deps() {
  return {
    cvs: { get: () => cv, sourcePdfFor: () => null },
    jobs: { getJob: () => ({ title: "Mapping engineer", company: "Sample", descriptionExcerpt: "Mapping tools", url: "https://example.com/job" }) },
    read: async () => "Mapping engineer vacancy",
    projects: async () => [repo],
    compose: async () => JSON.stringify({ edits: [{ id: "2", text: "Built Transit, a public mapping tool." }], role: "Mapping engineer", letter, projects: [repo.name] }),
  };
}
for (const input of [{ url: "https://example.com/job" }, { details: "Mapping engineer vacancy" },
  { url: "https://example.com/job", details: "Mapping engineer vacancy" }, { jobId: "found" }]) {
  test("prepares CV and letter from " + Object.keys(input).join(" and "), async () => {
    const packet = await tailorCv({ ...input, expectedVersion: 2 }, deps());
    assert.equal(Buffer.from(packet.file, "base64").toString(), "Summary\nProjects\n  • Built Transit, a public mapping tool.");
    assert.equal(packet.letter, letter);
    assert.deepEqual(packet.projects, [repo]);
    assert.equal(packet.changes, 1);
  });
}
test("uses supplied details if the listing is unavailable and rejects stale versions", async () => {
  const services = { ...deps(), read: async () => { throw new Error("unavailable"); } };
  const input = { url: "https://example.com/job", expectedVersion: 2 };
  await assert.rejects(tailorCv(input, services), /Paste the job description/);
  assert.match((await tailorCv({ ...input, details: "Mapping tools" }, services)).warning, /supplied job details/);
  await assert.rejects(tailorCv({ ...input, expectedVersion: 1 }, services), /saved CV changed/);
});
test("Word edits keep formatting, linked text and other package parts", async () => {
  const zip = new JSZip();
  const xml = '<w:document><w:p><w:r><w:b/><w:t>Existing project</w:t></w:r><w:hyperlink><w:r><w:t>Portfolio</w:t></w:r></w:hyperlink></w:p></w:document>';
  zip.file("word/document.xml", xml);
  zip.file("word/styles.xml", "<styles/>");
  const source = await zip.generateAsync({ type: "nodebuffer" });
  assert.deepEqual((await documentLayout("docx", source)).slots, [{ id: "0", text: "Existing project" }]);
  const {file} = await documentLayout("docx", source, {0: "Transit & maps"});
  const copy = await JSZip.loadAsync(Buffer.from(file, "base64"));
  assert.equal(await copy.file("word/document.xml").async("string"), xml.replace("Existing project", "Transit &amp; maps"));
  assert.equal(await copy.file("word/styles.xml").async("string"), "<styles/>");
});
test("includes public and authorized private projects owned by the authenticated account", async () => {
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://api.githubcopilot.com/mcp/");
    assert.equal(options.headers.Authorization, "Bearer test-only");
    const call = JSON.parse(options.body);
    let result;
    if (call.method === "initialize") result = { protocolVersion: "2025-03-26" };
    else if (call.method === "notifications/initialized") return new Response(null, { status: 202 });
    else if (call.params.name === "get_me") result = { content: [{type:"text", text:'{"login":"candidate"}'}] };
    else {
      assert.equal(call.params.arguments.query, "user:candidate fork:false archived:false");
      result = { structuredContent: { items: [{full_name:repo.name, description:"Mapping tools"}, {full_name:"candidate/private-tool", private:true}, {full_name:"other/demo", private:true}] } };
    }
    return Response.json({ id: call.id, result });
  };
  const found = await githubProjects({token:"test-only", fetchImpl});
  assert.deepEqual(found.map(r => [r.name, r.private]), [[repo.name, false], ["candidate/private-tool", true]]);
});

test("returns verified independent PDF edits when another line does not fit", async () => {
  const services = {
    ...deps(),
    cvs: { get: () => cv, sourcePdfFor: () => ({ data: Buffer.from("original") }) },
    compose: async () => JSON.stringify({ edits: [{ id: "1", text: "Long replacement" }, { id: "2", text: "Transit maps" }], letter, projects: [] }),
    layout: async (_format, _source, edits) => {
      if (!edits) return { slots: [{ id: "1", text: "Short" }, { id: "2", text: "Accessible transit mapping software" }] };
      if (edits["1"]) throw new Error("Shorten the replacement for slot 1 to fit its original width.");
      return { file: "verified" };
    },
  };
  const packet = await tailorCv({ details: "Transit developer", expectedVersion: 2 }, services);
  assert.equal(packet.changes, 1);
  assert.equal(packet.file, "verified");
  assert.match(packet.warning, /original wording on 1 line/);
});
