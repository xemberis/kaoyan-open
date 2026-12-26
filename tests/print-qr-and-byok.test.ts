import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import jsQR from "jsqr";
import {
  BYOK_PRESETS,
  clearByokSecret,
  estimateTokensAndCost,
  evaluateOutboundConsent,
  executeSingleTurnByok,
  loadByokSecret,
  redactSecrets,
  saveByokSecret,
  testByokConnection,
  validateByokEndpoint,
} from "@kaoyan-open/byok-client";
import {
  exportUserBundle,
  openDatabase,
  scanAndImportContentPacks,
} from "@kaoyan-open/kernel-schema";
import {
  buildBookletDocxBuffer,
  decodeBatchQrPayload,
  decodeQuestionQrPayload,
  encodeBatchQrPayload,
  encodeQuestionQrPayload,
  renderQrRgba,
  renderQrSvg,
  resolveBatchQrLocally,
  resolveQrLocally,
} from "@kaoyan-open/print-qr";

process.env.KAOYAN_OPEN_TEST_MODE = "1";

test("QR payload encodes no answer/identity, renders valid offline SVG, blocks sealed premature item, and falls back on mismatch", () => {
  const payload = encodeQuestionQrPayload({
    v: 1,
    packId: "demo-reliability-stub",
    packVersion: "0.1.0",
    questionId: "Q-DEMO-01",
    rubricVersion: "rubric-demo-v1",
    pointIds: ["demo.retest.same_tool", "demo.retest.pairing"],
  });
  assert.ok(payload.startsWith("KYOPEN1|"));
  assert.equal(payload.includes("answer"), false);

  const decoded = decodeQuestionQrPayload(payload);
  assert.deepEqual(decoded?.pointIds, ["demo.retest.same_tool", "demo.retest.pairing"]);

  const svg = renderQrSvg(payload, { sizePx: 120 });
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes("</svg>"));
  assert.ok(svg.includes("<path d=\"M"));

  const packs = [{ pack_id: "demo-reliability-stub", pack_version: "0.1.0", enabled: true }];
  const index = [
    {
      pack_id: "demo-reliability-stub",
      pack_version: "0.1.0",
      question_id: "Q-DEMO-01",
      rubric_version: "rubric-demo-v1",
      role: "initial" as const,
      stem: "首练题干",
      reference_answer: "参考答案",
      unlocked: true,
    },
    {
      pack_id: "demo-reliability-stub",
      pack_version: "0.1.0",
      question_id: "Q-DEMO-01-V1",
      rubric_version: "rubric-demo-v1",
      role: "sealed_variant" as const,
      stem: "密封变式题干",
      reference_answer: "密封答案",
      unlocked: false,
    },
  ];

  // Valid initial question resolves cleanly
  const okRes = resolveQrLocally(payload, packs, index);
  assert.equal(okRes.status, "resolved");
  assert.equal(okRes.question?.question_id, "Q-DEMO-01");

  // Sealed premature variant MUST be blocked
  const sealedPayload = encodeQuestionQrPayload({
    v: 1,
    packId: "demo-reliability-stub",
    packVersion: "0.1.0",
    questionId: "Q-DEMO-01-V1",
    rubricVersion: "rubric-demo-v1",
    pointIds: ["demo.retest.pairing"],
  });
  const sealedRes = resolveQrLocally(sealedPayload, packs, index);
  assert.equal(sealedRes.status, "sealed_locked");
  assert.equal(sealedRes.question, null);

  // Version mismatch & corrupted QR degrade to local manual fallback
  const mismatch = resolveQrLocally(
    "KYOPEN1|demo-reliability-stub|9.9.9|Q-DEMO-01|rubric-demo-v1|p1",
    packs,
    index,
  );
  assert.equal(mismatch.status, "version_mismatch");
  assert.equal(mismatch.fallbackRequired, true);

  const invalid = resolveQrLocally("CORRUPTED_QR_DATA", packs, index);
  assert.equal(invalid.status, "invalid_payload");
  assert.equal(invalid.fallbackRequired, true);
});

test("BYOK defaults OFF, enforces strict rights∩consent intersection, falls back offline, and never leaks secret key", async () => {
  const sandbox = path.resolve(process.cwd(), "tmp-test", `byok-${Date.now()}`);
  fs.mkdirSync(sandbox, { recursive: true });
  const fakeKey = ["sk", "test", "synthetic", "1234567890123456"].join("-");

  try {
    saveByokSecret(fakeKey, sandbox);
    assert.equal(loadByokSecret(sandbox)?.apiKey, fakeKey);

    // 1. Even if user confirms, content pack allow_external_processing=false blocks outbound!
    const blockedByRights = evaluateOutboundConsent({
      byokEnabled: true,
      offlineMode: false,
      hasConfiguredKey: true,
      userConfirmed: true,
      contentPackAllowExternal: false,
      sourceLabel: "demo-reliability-stub",
      conceptIds: ["demo.retest_pairing"],
      selectedScope: "scope-demo-generic",
      fields: ["payload_text"],
      payloadText: "测试外发文本",
      provider: "OpenAI-Compatible",
      endpointUrl: "https://api.example.invalid/v1",
      model: "gpt-4o-mini",
    });
    assert.equal(blockedByRights.allowed, false);
    assert.equal(blockedByRights.fallbackToLocal, true);

    // 2. Offline mode falls back cleanly without network call
    const offlineRun = await executeSingleTurnByok(
      {
        byokEnabled: true,
        offlineMode: true,
        userConfirmed: true,
        contentPackAllowExternal: true,
        sourceLabel: "用户自有笔记",
        conceptIds: ["demo.retest_pairing"],
        selectedScope: "scope-demo-generic",
        fields: ["notes_text"],
        payloadText: "用户自有笔记",
        provider: "OpenAI-Compatible",
        endpointUrl: "https://api.example.invalid/v1",
        model: "gpt-4o-mini",
      },
      { repoRoot: sandbox },
    );
    assert.equal(offlineRun.executed, false);
    assert.equal(offlineRun.fallbackToLocal, true);

    // 3. Error redaction strips real key
    const redacted = redactSecrets(`Request failed with key ${fakeKey}`, fakeKey);
    assert.equal(redacted.includes(fakeKey), false);
    assert.ok(redacted.includes("[REDACTED_KEY]"));

    // 4. User export bundle NEVER contains the BYOK secret
    const db = openDatabase(":memory:");
    scanAndImportContentPacks(db, path.resolve(process.cwd(), "content-packs"));
    const exported = JSON.stringify(exportUserBundle(db));
    assert.equal(exported.includes(fakeKey), false);
    db.close();

    clearByokSecret(sandbox);
    assert.equal(loadByokSecret(sandbox), null);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test("ISO 18004 QR real jsQR round-trip decoding across short/medium/long payloads with 4-module quiet zone", () => {
  const payloads = [
    encodeQuestionQrPayload({
      v: 1,
      packId: "psych-312-reliability",
      packVersion: "0.1.0",
      questionId: "Q-REL-01",
      rubricVersion: "rubric-rel-v1",
      pointIds: ["pt.ctt.formula"],
    }),
    encodeQuestionQrPayload({
      v: 1,
      packId: "psych-312-reliability",
      packVersion: "0.1.0",
      questionId: "Q-REL-03",
      rubricVersion: "rubric-rel-v1",
      pointIds: [
        "pt.retest.same_tool",
        "pt.retest.pairing",
        "pt.retest.correlation",
        "pt.retest.relative_pos",
        "pt.retest.interval_bias",
      ],
    }),
    encodeQuestionQrPayload({
      v: 1,
      packId: "psych-312-reliability",
      packVersion: "0.1.0",
      questionId: "Q-REL-08",
      rubricVersion: "rubric-rel-v1",
      pointIds: [
        "pt.sem.formula",
        "pt.sem.ci_meaning",
        "pt.factors.heterogeneity",
        "pt.factors.length",
        "pt.factors.difficulty",
        "pt.factors.standardization",
      ],
    }),
  ];

  for (const p of payloads) {
    const svg = renderQrSvg(p);
    // Default quiet zone is 4 modules: viewBox total = matrixSize + 8
    const vbMatch = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
    assert.ok(vbMatch, "SVG must have viewBox");
    assert.equal(vbMatch[1], vbMatch[2]);

    const rgba = renderQrRgba(p, { scale: 4, marginModules: 4 });
    const decoded = jsQR(rgba.data, rgba.width, rgba.height);
    assert.ok(decoded, `jsQR failed to decode payload: ${p}`);
    assert.equal(decoded.data, p);
  }

  // Unified Batch QR (KYOPEN1B|...) real jsQR round-trip decode + DOCX export check
  const batchPayload = encodeBatchQrPayload({
    v: 1,
    packId: "psych-312-reliability",
    packVersion: "0.1.0",
    rubricVersion: "rubric-rel-v1",
    questionIds: ["Q-REL-01", "Q-REL-02", "Q-REL-03", "Q-REL-04", "Q-REL-05", "Q-REL-06", "Q-REL-07", "Q-REL-08"],
  });
  const batchDecoded = decodeBatchQrPayload(batchPayload);
  assert.equal(batchDecoded?.questionIds.length, 8);
  const batchRgba = renderQrRgba(batchPayload, { scale: 4, marginModules: 4 });
  const batchQrHit = jsQR(batchRgba.data, batchRgba.width, batchRgba.height);
  assert.ok(batchQrHit, "jsQR must decode 8-question unified Batch QR");
  assert.equal(batchQrHit.data, batchPayload);

  const batchRes = resolveBatchQrLocally(
    batchPayload,
    [{ pack_id: "psych-312-reliability", pack_version: "0.1.0", enabled: true }],
    [
      {
        pack_id: "psych-312-reliability",
        pack_version: "0.1.0",
        question_id: "Q-REL-01",
        rubric_version: "rubric-rel-v1",
        role: "initial",
        stem: "题干1",
        reference_answer: "绝密参考答案文本",
        unlocked: true,
      },
      {
        pack_id: "psych-312-reliability",
        pack_version: "0.1.0",
        question_id: "Q-REL-02",
        rubric_version: "rubric-rel-v1",
        role: "sealed_variant",
        stem: "密封题干2",
        reference_answer: "密封答案2",
        unlocked: false,
      },
    ],
  );
  assert.equal(batchRes.status, "partial_sealed");
  assert.equal(batchRes.questions.length, 1);
  assert.equal(batchRes.blockedSealedCount, 1);

  const docx = buildBookletDocxBuffer({
    mode: "questions",
    title: "闭卷默写题册",
    subtitle: "共 1 题",
    lineSpace: "standard",
    batchQrPayload: batchPayload,
    batchQrSvg: null,
    items: [
      {
        question_id: "Q-REL-01",
        question_version: "1.0.0",
        stem: "测试题干",
        reference_answer: "绝密参考答案文本",
        rubrics: [],
      },
    ],
  });
  assert.equal(docx[0], 0x50);
  assert.equal(docx[1], 0x4b);
  assert.equal(docx.toString("utf8").includes("绝密参考答案文本"), false);
});

test("validateByokEndpoint enforces HTTPS or explicit localhost, presets & mock single-turn execution", async () => {
  assert.equal(validateByokEndpoint("https://api.deepseek.com/v1").valid, true);
  assert.equal(validateByokEndpoint("http://127.0.0.1:11434/v1").isLocalLoopback, true);
  assert.equal(validateByokEndpoint("http://localhost:1234/v1").isLocalLoopback, true);

  assert.equal(validateByokEndpoint("http://api.example.com/v1").valid, false);
  assert.equal(validateByokEndpoint("file:///etc/passwd").valid, false);
  assert.equal(validateByokEndpoint("https://169.254.169.254/latest").valid, false);
  assert.equal(validateByokEndpoint("https://192.168.1.10/v1").valid, false);
  assert.equal(validateByokEndpoint("https://user:pass@api.openai.com/v1").valid, false);

  assert.ok(BYOK_PRESETS.some((p) => p.id === "ollama" && p.isLocal));
  const est = estimateTokensAndCost("重测信度个体配对相关", "http://127.0.0.1:11434/v1", "Ollama (Local)");
  assert.ok(est.estimatedCostLabel.includes("¥0.00"));

  // Local Ollama works without API key & degrades gracefully on plain text
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "qwen2.5:7b" }] }), { status: 200 });
    }
    return new Response("非JSON纯文本回复：重测信度需要个体配对。", { status: 200 });
  };

  const conn = await testByokConnection("http://127.0.0.1:11434/v1", { fetchImpl: mockFetch });
  assert.equal(conn.ok, true);
  assert.deepEqual(conn.modelsSample, ["qwen2.5:7b"]);

  const run = await executeSingleTurnByok(
    {
      byokEnabled: true,
      offlineMode: true, // local loopback allowed even in offline mode
      userConfirmed: true,
      contentPackAllowExternal: true,
      sourceLabel: "用户自有笔记",
      conceptIds: ["rel.retest"],
      selectedScope: "scope-312-2028-generic",
      fields: ["notes_text"],
      payloadText: "重测信度需要按学号配对",
      provider: "Ollama (Local)",
      endpointUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:7b",
    },
    { fetchImpl: mockFetch },
  );
  assert.equal(run.executed, true);
  assert.equal(run.degradedPlainText, true);
  assert.ok(run.outputText?.includes("[来源:"));
});
