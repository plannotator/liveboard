// Real end-to-end verification of Liveboard's MCP server and auto-installer:
// 1. Pinned modern `2026-07-28` client over Streamable HTTP (`/mcp`) exercising all 9 tools,
//    cropped PNG image block, in-place recapture preserving annotations, and local PNG upload.
// 2. Raw `2026-07-28` wire invariants (`server/discover`, `resultType`, `ttlMs`/`cacheScope`,
//    explicit `subscriptions/listen` rejection without SSE, DNS-rebinding Host/Origin 403 guards).
// 3. Legacy `2025-11-25` client compatibility over `/mcp`.
// 4. Real child-process stdio transport (`node packages/server/src/cli.ts mcp`).
// 5. Zero-friction MCP auto-installer (`installLiveboardMcp`) across Claude, Codex, Cursor, Antigravity.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { readPngDimensions } from "../packages/core/src/store.ts";
import { LIVEBOARD_MCP_TOOLS } from "../packages/server/src/mcp.ts";
import {
  inspectLiveboardAgentConnections,
  installLiveboardMcp,
  nodeTypeStripArgs,
} from "../packages/server/src/mcp-install.ts";
import { startLiveboardServer } from "../packages/server/src/server.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

let fixtureVersion = 1;
const fixtureServer = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><body style="margin:0;padding:48px;font-family:sans-serif;background:${
    fixtureVersion === 1 ? "#ffffff" : "#eef2ff"
  }"><h1>Liveboard MCP Fixture v${fixtureVersion}</h1><button>Primary Action</button></body></html>`);
});
await new Promise((r) => fixtureServer.listen(0, "127.0.0.1", r));
const fixturePort = fixtureServer.address().port;
const fixtureUrl = `http://127.0.0.1:${fixturePort}`;

const dataDir = mkdtempSync(join(tmpdir(), "liveboard-mcp-e2e-"));
const liveboard = await startLiveboardServer({ dataDir, port: 0 });

try {
  // -------------------------------------------------------------------------
  // 1. Modern 2026-07-28 client over Streamable HTTP (`/mcp`)
  const modernClient = new Client(
    { name: "liveboard-test-modern", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await modernClient.connect(new StreamableHTTPClientTransport(new URL(liveboard.mcpUrl)));

  const listed = await modernClient.listTools();
  const expectedNames = Object.values(LIVEBOARD_MCP_TOOLS);
  assert.deepEqual(
    listed.tools.map((t) => t.name),
    expectedNames,
    "Tools must register in exact deterministic order",
  );

  // Call liveboard_get_guide for built-in craft playbooks (overview, storyboard, annotations)
  const guideRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_GUIDE,
    arguments: { topic: "storyboard" },
  });
  assert.equal(guideRes.isError, undefined);
  assert.ok(
    guideRes.structuredContent.guide.includes("add_system_beat"),
    "Storyboard guide must teach agents about system beats and transitions",
  );

  // Create board, two pages, a divider, a storyboard, and a behind-the-scenes system beat
  const createdBoard = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "create_board", title: "MCP Test App" },
  });
  assert.equal(createdBoard.isError, undefined);
  const boardId = createdBoard.structuredContent.board.id;

  const pg1 = (
    await modernClient.callTool({
      name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
      arguments: { action: "create_page", boardId, title: "1 Marketing" },
    })
  ).structuredContent.page;
  const div = (
    await modernClient.callTool({
      name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
      arguments: { action: "create_divider", boardId, title: "App" },
    })
  ).structuredContent.page;
  const pg2 = (
    await modernClient.callTool({
      name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
      arguments: { action: "create_page", boardId, title: "2 Inside" },
    })
  ).structuredContent.page;
  const sb1 = (
    await modernClient.callTool({
      name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
      arguments: { action: "create_storyboard", boardId, title: "Invite flow" },
    })
  ).structuredContent.page;
  assert.equal(sb1.kind, "storyboard");

  const sysBeat = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: {
      action: "add_system_beat",
      boardId,
      pageId: sb1.id,
      title: "Invite email sent",
      description: "Signed 7-day token created",
      transitionLabel: "Clicks Send",
    },
  });
  assert.equal(sysBeat.isError, undefined);
  assert.equal(sysBeat.structuredContent.screen.beat.kind, "system");

  const reordered = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "reorder_pages", boardId, order: [pg2.id, div.id, pg1.id, sb1.id] },
  });
  assert.deepEqual(reordered.structuredContent.pageOrder, [pg2.id, div.id, pg1.id, sb1.id]);

  // Capture a live screen onto pg1
  const capRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.CAPTURE_SCREEN,
    arguments: {
      boardId,
      pageId: pg1.id,
      sectionTitle: "Desktop",
      title: "Landing",
      url: fixtureUrl,
      width: 1280,
      height: 800,
    },
  });
  assert.equal(capRes.isError, undefined);
  const screenId = capRes.structuredContent.screen.id;
  const hashBefore = liveboard.store.getScreen(screenId).image.hash;

  // Report viewer focus via HTTP (simulating browser) and verify liveboard_get_user_focus sees it!
  await fetch(`${liveboard.url}/api/liveboard/focus`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ boardId, pageId: pg1.id, screenId, annotationId: null, mode: "focus" }),
  });
  const focusRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_USER_FOCUS,
    arguments: {},
  });
  assert.equal(focusRes.structuredContent.viewerConnected, true);
  assert.equal(focusRes.structuredContent.focus.pageId, pg1.id);
  assert.equal(focusRes.structuredContent.focus.screenId, screenId);
  assert.equal(focusRes.structuredContent.focus.mode, "focus");

  // Add a comment bubble with an arrow, inspect via liveboard_list_annotations + liveboard_get_annotation
  const ann = liveboard.store.createAnnotation({
    boardId,
    screenId,
    anchor: { x: 0.3, y: 0.25 },
    author: "Ramos",
    body: "Make this heading bolder",
    markup: [
      {
        id: "mk_1",
        kind: "arrow",
        color: "#ef4444",
        strokeWidth: 4,
        from: { x: 0.3, y: 0.25 },
        to: { x: 0.18, y: 0.14 },
      },
    ],
  });

  const listAnns = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.LIST_ANNOTATIONS,
    arguments: { boardId, currentPageOnly: true },
  });
  assert.equal(listAnns.structuredContent.count, 1);
  assert.equal(listAnns.structuredContent.annotations[0].id, ann.id);

  const gotAnn = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_ANNOTATION,
    arguments: { annotationId: ann.id },
  });
  assert.equal(gotAnn.isError, undefined);
  const imgBlock = gotAnn.content.find((c) => c.type === "image");
  assert.ok(imgBlock, "liveboard_get_annotation must return cropped annotated PNG image block");
  const cropDims = readPngDimensions(Buffer.from(imgBlock.data, "base64"));
  assert.ok(cropDims && cropDims.width > 100 && cropDims.width < 2560, "Cropped PNG should be smaller than full 2x screen");

  // Reply and resolve inside the bubble
  const responded = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.RESPOND_ANNOTATION,
    arguments: { annotationId: ann.id, reply: "Bumped font weight to 700", status: "resolved" },
  });
  assert.equal(responded.structuredContent.annotation.status, "resolved");
  assert.equal(responded.structuredContent.annotation.replyCount, 1);

  // Recapture in place after app changes -> hash changes, ID + annotation preserved!
  fixtureVersion = 2;
  const recap = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.CAPTURE_SCREEN,
    arguments: { recaptureScreenId: screenId },
  });
  assert.equal(recap.structuredContent.refreshed, true);
  assert.notEqual(liveboard.store.getScreen(screenId).image.hash, hashBefore, "Recapture must update image pixels");
  assert.equal(liveboard.store.listAnnotations(boardId, { screenId }).length, 1, "Recapture must preserve annotations");

  // Upload a local PNG by file path (never inline base64 in tool args)
  const rawAsset = liveboard.store.readAsset(hashBefore);
  const samplePngPath = join(dataDir, "sample-ios.png");
  writeFileSync(samplePngPath, rawAsset.buffer);
  const uploaded = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.UPLOAD_SCREEN,
    arguments: { boardId, pageId: pg2.id, filePath: samplePngPath, title: "iOS Snapshot", scale: 2 },
  });
  assert.equal(uploaded.isError, undefined);
  assert.equal(uploaded.structuredContent.screen.title, "iOS Snapshot");
  const uploadedId = uploaded.structuredContent.screen.id;

  // Agent can soft-delete a screen and restore it cleanly over MCP
  const delScreenRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "delete_screen", screenId: uploadedId },
  });
  assert.equal(delScreenRes.isError, undefined);
  assert.equal(delScreenRes.structuredContent.deletedScreenId, uploadedId);
  assert.equal(delScreenRes.structuredContent.recoverable, true);
  assert.equal(liveboard.store.getScreen(uploadedId), null, "Deleted screen should leave active screens");
  assert.ok(
    liveboard.store.getBoardSnapshot(boardId).deletedScreens.some((s) => s.id === uploadedId),
    "Deleted screen must appear in BoardSnapshot.deletedScreens",
  );
  const restoreRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "restore_screen", screenId: uploadedId },
  });
  assert.equal(restoreRes.isError, undefined);
  assert.equal(restoreRes.structuredContent.restoredScreenId, uploadedId);
  assert.ok(liveboard.store.getScreen(uploadedId), "Restored screen must return to active screens");

  // Write an HTML prototype screen + attach clickable next-state action buttons (inline HTML + jump link)
  const htmlRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.WRITE_HTML,
    arguments: {
      boardId,
      pageId: pg2.id,
      sectionTitle: "Prototypes",
      title: "Share Flow Mockup",
      stateLabel: "Default",
      width: 960,
      height: 640,
      html: `<!doctype html><html><body style="margin:0;padding:32px;font-family:sans-serif"><h1>Share Flow</h1><button id="go">Share</button></body></html>`,
    },
  });
  assert.equal(htmlRes.isError, undefined);
  const htmlScreenId = htmlRes.structuredContent.screen.id;
  assert.equal(htmlRes.structuredContent.screen.isHtml, true);

  const stateRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.ADD_SCREEN_STATE,
    arguments: {
      screenId: htmlScreenId,
      kind: "proposed",
      label: "Path A",
      description: "Opens simplified share dialog",
      recommended: true,
      html: `<!doctype html><html><body style="margin:0;padding:32px;font-family:sans-serif;background:#111;color:#fff"><h2>Share dialog open</h2></body></html>`,
    },
  });
  assert.equal(stateRes.isError, undefined);
  const pathAId = stateRes.structuredContent.screen.states.find((s) => s.label === "Path A").id;
  await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.ADD_SCREEN_STATE,
    arguments: {
      screenId: htmlScreenId,
      kind: "proposed",
      label: "Path B",
      description: "Inline share drawer",
      html: `<!doctype html><html><body style="margin:0;padding:32px;font-family:sans-serif;background:#111;color:#fff"><h2>Inline drawer</h2></body></html>`,
    },
  });
  // Board overview exposes recommended option & open decision, then updates when human picks Path B!
  const boardWithDecision = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_BOARD,
    arguments: { boardId, pageId: pg2.id },
  });
  const htmlBoardScreen = boardWithDecision.structuredContent.sections
    .flatMap((s) => s.screens)
    .find((sc) => sc.id === htmlScreenId);
  assert.equal(htmlBoardScreen.decision.status, "open");
  assert.equal(htmlBoardScreen.decision.recommendedStateId, pathAId);
  assert.equal(htmlBoardScreen.decision.recommendedStateLabel, "Path A");

  // Human picks Path B -> agent reads back picked decision!
  const pathBId = htmlBoardScreen.states.find((s) => s.label === "Path B").id;
  liveboard.store.setScreenDecision(htmlScreenId, pathBId);
  const boardAfterPick = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_BOARD,
    arguments: { boardId, pageId: pg2.id },
  });
  const pickedScreen = boardAfterPick.structuredContent.sections
    .flatMap((s) => s.screens)
    .find((sc) => sc.id === htmlScreenId);
  assert.equal(pickedScreen.decision.status, "picked");
  assert.equal(pickedScreen.decision.pickedStateId, pathBId);
  assert.equal(pickedScreen.decision.pickedStateLabel, "Path B");
  assert.equal(stateRes.isError, undefined);
  assert.equal(stateRes.structuredContent.screen.states.length, 1);
  assert.equal(stateRes.structuredContent.screen.states[0].kind, "proposed");
  assert.equal(stateRes.structuredContent.screen.proposal.kind, "change");

  const jumpStateRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.ADD_SCREEN_STATE,
    arguments: {
      screenId: htmlScreenId,
      label: "Jump to Landing",
      targetScreenId: screenId,
    },
  });
  assert.equal(jumpStateRes.isError, undefined);
  assert.equal(jumpStateRes.structuredContent.screen.states.length, 3);

  // Confirm liveboard_get_board reports isHtml, proposal, decision, and state kinds on the HTML screen
  const boardSummaryRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_BOARD,
    arguments: { boardId, pageId: pg2.id },
  });
  const protoEntry = boardSummaryRes.structuredContent.sections
    .flatMap((s) => s.screens)
    .find((s) => s.id === htmlScreenId);
  assert.equal(protoEntry.isHtml, true);
  assert.equal(protoEntry.proposal.kind, "change");
  assert.equal(protoEntry.states.length, 3);
  assert.equal(protoEntry.states[0].label, "Path A");
  assert.equal(protoEntry.states[0].recommended, true);
  assert.equal(protoEntry.states[0].kind, "proposed");

  // Updating base HTML in place bumps version v1 -> v2, keeps history, clears superseded proposals, keeps normal states
  await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.WRITE_HTML,
    arguments: {
      boardId,
      screenId: htmlScreenId,
      pageId: pg2.id,
      sectionTitle: "Prototypes",
      title: "Share Flow Mockup",
      html: `<!doctype html><html><body style="margin:0;padding:32px;font-family:sans-serif"><h1>Share Flow v2</h1></body></html>`,
    },
  });
  const afterV2 = liveboard.store.getScreen(htmlScreenId);
  assert.equal(afterV2.version, 2, "Updating HTML in place must bump screen version to v2");
  assert.equal(afterV2.history.length, 1, "Prior version snapshot must be stored in history");
  assert.equal(afterV2.states.filter((s) => s.kind === "proposed").length, 0, "Superseded proposals must clear on v2 update");
  assert.equal(afterV2.states.filter((s) => s.kind !== "proposed").length, 1, "Regular UI states must be preserved");
  assert.equal(protoEntry.states[2].targetScreenId, screenId);

  // Multi-board lifecycle over MCP: create second board, rename, archive, restore + previewHashes
  const b2Res = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "create_board", title: "Mobile App", description: "iOS & Android flows" },
  });
  assert.equal(b2Res.isError, undefined);
  const b2Id = b2Res.structuredContent.board.id;
  const renameB2 = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "rename_board", boardId: b2Id, title: "Mobile Checkout" },
  });
  assert.equal(renameB2.structuredContent.board.name, "Mobile Checkout");
  const archB2 = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "archive_board", boardId: b2Id },
  });
  assert.equal(archB2.structuredContent.archivedBoardId, b2Id);
  assert.equal(liveboard.store.listBoards().some((b) => b.id === b2Id), false, "Archived board must leave active list");
  assert.equal(
    liveboard.store.listBoards({ archivedOnly: true }).some((b) => b.id === b2Id),
    true,
    "Archived board must appear in archived list",
  );
  const restB2 = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    arguments: { action: "restore_board", boardId: b2Id },
  });
  assert.equal(restB2.structuredContent.restoredBoardId, b2Id);
  const activeBoardSummaries = liveboard.store.listBoards();
  const mainSummary = activeBoardSummaries.find((b) => b.id === boardId);
  assert.ok(mainSummary && mainSummary.previewHashes.length >= 1, "Board summary must include previewHashes for Figma-style cards");

  // View full screen image
  const imgRes = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_SCREEN_IMAGE,
    arguments: { screenId, annotated: false },
  });
  assert.ok(imgRes.content.some((c) => c.type === "image"));

  // Recoverable domain error for unknown board (never crashes transport)
  const missing = await modernClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_BOARD,
    arguments: { boardId: "brd_does_not_exist" },
  });
  assert.equal(missing.isError, true);

  await modernClient.close();
  console.log("PASS 1/5: Modern 2026-07-28 MCP client over HTTP (/mcp) exercised all 12 tools cleanly");

  // -------------------------------------------------------------------------
  // 2. Raw 2026-07-28 wire checks + DNS-rebinding Host/Origin guards
  const discoverRes = await fetch(liveboard.mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "server/discover",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.equal(discoverRes.status, 200);
  const discoverBody = await discoverRes.json();
  assert.equal(discoverBody.result.resultType, "complete");
  assert.equal(typeof discoverBody.result.ttlMs, "number");
  assert.ok(discoverBody.result.supportedVersions.includes("2026-07-28"));

  // subscriptions/listen explicitly rejected without opening SSE (`maxSubscriptions: 0`)
  const listenRes = await fetch(liveboard.mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "subscriptions/listen",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "subscriptions/listen",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.notEqual(
    listenRes.headers.get("content-type")?.includes("text/event-stream"),
    true,
    "subscriptions/listen must reject without opening SSE",
  );
  const listenBody = await listenRes.json();
  assert.ok(listenBody.error, "subscriptions/listen must return JSON-RPC error");

  // Evil Origin rejected with 403 before MCP dispatch
  const evilOriginRes = await fetch(liveboard.mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example.com",
    },
    body: "{}",
  });
  assert.equal(evilOriginRes.status, 403, "Non-localhost Origin must be rejected with 403");
  console.log("PASS 2/5: Raw 2026-07-28 wire invariants, listen rejection, and 403 Origin guard verified");

  // -------------------------------------------------------------------------
  // 3. Legacy 2025-11-25 client compatibility over `/mcp`
  const legacyClient = new Client(
    { name: "liveboard-test-legacy", version: "1.0.0" },
    { versionNegotiation: { mode: "legacy" } },
  );
  await legacyClient.connect(new StreamableHTTPClientTransport(new URL(liveboard.mcpUrl)));
  const legacyTools = await legacyClient.listTools();
  assert.equal(legacyTools.tools.length, expectedNames.length);
  const legacyBoard = await legacyClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_BOARD,
    arguments: { boardId },
  });
  assert.equal(legacyBoard.isError, undefined);
  await legacyClient.close();
  console.log("PASS 3/5: Legacy 2025-11-25 MCP client compatibility verified over /mcp");

  // -------------------------------------------------------------------------
  // 4. Real child-process stdio transport (`node packages/server/src/cli.ts mcp`)
  const stdioTransport = new StdioClientTransport({
    command: process.execPath,
    args: [...nodeTypeStripArgs(), join(root, "packages/server/src/cli.ts"), "mcp", "--server", liveboard.url],
    stderr: "pipe",
  });
  const stdioClient = new Client({ name: "liveboard-test-stdio", version: "1.0.0" });
  await stdioClient.connect(stdioTransport);
  const stdioTools = await stdioClient.listTools();
  assert.equal(stdioTools.tools.length, expectedNames.length);
  const stdioBoard = await stdioClient.callTool({
    name: LIVEBOARD_MCP_TOOLS.GET_BOARD,
    arguments: { boardId },
  });
  assert.equal(stdioBoard.structuredContent.board.id, boardId);
  await stdioClient.close();
  console.log("PASS 4/5: Real child-process stdio transport (liveboard mcp) verified with clean stdout");

  // -------------------------------------------------------------------------
  // 5. Zero-friction MCP auto-installer & live status inspection across all supported agents
  const fakeHome = mkdtempSync(join(tmpdir(), "liveboard-mcp-install-"));
  try {
    mkdirSync(join(fakeHome, ".claude"), { recursive: true });
    mkdirSync(join(fakeHome, ".codex"), { recursive: true });
    mkdirSync(join(fakeHome, ".cursor"), { recursive: true });
    mkdirSync(join(fakeHome, ".gemini"), { recursive: true });
    mkdirSync(join(fakeHome, ".gemini", "antigravity-cli"), { recursive: true });
    mkdirSync(join(fakeHome, ".config", "opencode"), { recursive: true });
    mkdirSync(join(fakeHome, ".pi", "agent"), { recursive: true });
    mkdirSync(join(fakeHome, ".config", "zed"), { recursive: true });
    mkdirSync(join(fakeHome, ".hermes"), { recursive: true });
    writeFileSync(
      join(fakeHome, ".claude.json"),
      JSON.stringify({ mcpServers: { existing: { command: "echo" } } }, null, 2),
    );
    writeFileSync(
      join(fakeHome, ".codex", "config.toml"),
      `model = "o3"\n\n[mcp_servers.paper]\ncommand = "/bin/paper"\nargs = [ "mcp" ]\n`,
    );
    writeFileSync(join(fakeHome, ".cursor", "mcp.json"), `{"mcpServers":{}}\n`);
    writeFileSync(join(fakeHome, ".gemini", "settings.json"), `{"theme":"dark"}\n`);
    writeFileSync(join(fakeHome, ".config", "opencode", "opencode.json"), `{"$schema":"https://opencode.ai/config.json"}\n`);
    writeFileSync(join(fakeHome, ".config", "zed", "settings.json"), `{"theme":"One Dark"}\n`);
    writeFileSync(
      join(fakeHome, ".hermes", "config.yaml"),
      `model: claude-sonnet\n\nmcp_servers:\n  existing:\n    command: "echo"\n`,
    );

    const beforeStatus = inspectLiveboardAgentConnections({
      serverUrl: liveboard.url,
      mcpUrl: liveboard.mcpUrl,
      homeDir: fakeHome,
    });
    assert.equal(beforeStatus.agents.length, 14, "Should expose all 13 installable agents + Other");
    assert.equal(beforeStatus.agents.filter((a) => a.connected).length, 0);

    const first = installLiveboardMcp({ agents: "auto", transport: "stdio", homeDir: fakeHome });
    const installedFirst = first.filter((r) => r.status === "installed");
    const skippedFirst = first.filter((r) => r.status === "skipped");
    assert.equal(installedFirst.length, 9, `Expected 9 detected agents installed, got ${installedFirst.length}`);
    assert.equal(skippedFirst.length, 4, `Expected 4 undetected agents skipped, got ${skippedFirst.length}`);

    const claudeCfg = JSON.parse(readFileSync(join(fakeHome, ".claude.json"), "utf8"));
    assert.ok(claudeCfg.mcpServers.existing, "Must preserve existing MCP entries");
    assert.ok(claudeCfg.mcpServers.liveboard.args.includes("mcp"));

    const opencodeCfg = JSON.parse(readFileSync(join(fakeHome, ".config", "opencode", "opencode.json"), "utf8"));
    assert.equal(opencodeCfg.mcp.liveboard.type, "local");
    assert.equal(opencodeCfg.mcp.liveboard.enabled, true);

    const zedCfg = JSON.parse(readFileSync(join(fakeHome, ".config", "zed", "settings.json"), "utf8"));
    assert.ok(zedCfg.context_servers.liveboard.command);

    const codexToml = readFileSync(join(fakeHome, ".codex", "config.toml"), "utf8");
    assert.ok(codexToml.includes("[mcp_servers.paper]"), "Must preserve existing Codex servers");
    assert.ok(codexToml.includes("[mcp_servers.liveboard]"), "Must add liveboard section");

    const afterStatus = inspectLiveboardAgentConnections({
      serverUrl: liveboard.url,
      mcpUrl: liveboard.mcpUrl,
      homeDir: fakeHome,
    });
    for (const id of ["claude", "codex", "cursor", "opencode", "antigravity", "pi", "gemini", "zed", "hermes"]) {
      const entry = afterStatus.agents.find((a) => a.id === id);
      assert.equal(entry?.connected, true, `Expected ${id} to report connected after install`);
    }

    const hermesYaml = readFileSync(join(fakeHome, ".hermes", "config.yaml"), "utf8");
    assert.ok(hermesYaml.includes("  existing:"), "Must preserve existing Hermes MCP servers");
    assert.ok(hermesYaml.includes("  liveboard:"), "Must add liveboard under mcp_servers");

    // Re-running with http transport updates idempotently without duplicating sections
    const second = installLiveboardMcp({
      agents: "auto",
      transport: "http",
      httpUrl: "http://127.0.0.1:47910/mcp",
      homeDir: fakeHome,
    });
    assert.equal(second.filter((r) => r.status === "updated").length, 9);
    const codexToml2 = readFileSync(join(fakeHome, ".codex", "config.toml"), "utf8");
    assert.equal(codexToml2.match(/\[mcp_servers\.liveboard\]/gu)?.length, 1);
    assert.ok(codexToml2.includes('url = "http://127.0.0.1:47910/mcp"'));
    const hermesYaml2 = readFileSync(join(fakeHome, ".hermes", "config.yaml"), "utf8");
    assert.equal(hermesYaml2.match(/^  liveboard:/gmu)?.length, 1);
    assert.ok(hermesYaml2.includes('url: "http://127.0.0.1:47910/mcp"'));
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
  console.log("PASS 5/5: Zero-friction MCP auto-installer & live status inspection verified across all agents");

  console.log("\nALL 5/5 MCP VERIFICATION CHECKS PASSED.");
} finally {
  await liveboard.close();
  await new Promise((r) => fixtureServer.close(r));
  rmSync(dataDir, { recursive: true, force: true });
}
