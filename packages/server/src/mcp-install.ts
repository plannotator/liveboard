// Zero-friction local MCP auto-installer and live status inspector for all major coding agents.
// Mirrors Paper's one-click local desktop connect UX + Plannotator Inbox's full harness coverage:
// zero auth, zero manual JSON/TOML editing, non-destructive, idempotent.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AgentConnectionInfo,
  AgentConnectionsStatus,
  AgentHarnessId,
} from "@liveboard/core";

export type SupportedAgent = Exclude<AgentHarnessId, "other">;

export const ALL_INSTALLABLE_AGENTS: readonly SupportedAgent[] = [
  "claude",
  "codex",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "gemini",
  "vscode",
  "windsurf",
  "qwen",
  "zed",
  "kiro",
  "hermes",
];

export interface InstallMcpOptions {
  readonly agents: readonly SupportedAgent[] | "auto";
  readonly transport: "stdio" | "http";
  readonly httpUrl?: string;
  readonly dataDir?: string;
  readonly homeDir?: string;
  readonly cliPath?: string;
  readonly dryRun?: boolean;
}

export interface InstallMcpResult {
  readonly agent: SupportedAgent;
  readonly configPath: string;
  readonly status: "installed" | "updated" | "skipped";
  readonly reason?: string;
}

const SERVER_NAME = "liveboard";
const DEFAULT_CLI_PATH = resolve(fileURLToPath(new URL("./cli.ts", import.meta.url)));

function shellWord(word: string): string {
  return /^[A-Za-z0-9_\-./:=@%+,~]+$/u.test(word) ? word : `'${word.replace(/'/gu, "'\\''")}'`;
}

function shellLine(words: readonly string[]): string {
  return words.map(shellWord).join(" ");
}

export function nodeTypeStripArgs(versions: NodeJS.ProcessVersions = process.versions): string[] {
  if ("bun" in versions || "deno" in versions) return [];
  const [major = 0, minor = 0] = (versions.node ?? "").split(".").map(Number);
  return major === 22 && minor >= 6 && minor < 18 ? ["--experimental-strip-types"] : [];
}

function buildStdioSpec(cliPath: string, dataDir?: string): { command: string; args: string[] } {
  const args = [...nodeTypeStripArgs(), cliPath, "mcp"];
  if (dataDir) args.push("--data-dir", resolve(dataDir));
  return { command: process.execPath, args };
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function hasNestedKey(obj: Record<string, unknown> | null, containerKey: string, serverName: string): boolean {
  if (!obj) return false;
  const sub = obj[containerKey];
  return Boolean(sub && typeof sub === "object" && !Array.isArray(sub) && serverName in (sub as Record<string, unknown>));
}

function upsertNestedJsonConfig(
  configPath: string,
  containerKey: string,
  serverName: string,
  entry: Record<string, unknown>,
  dryRun: boolean,
): "installed" | "updated" {
  const root = readJsonSafe(configPath) ?? {};
  const existingMap =
    root[containerKey] && typeof root[containerKey] === "object" && !Array.isArray(root[containerKey])
      ? { ...(root[containerKey] as Record<string, unknown>) }
      : {};
  const existed = serverName in existingMap;
  existingMap[serverName] = entry;
  root[containerKey] = existingMap;

  if (!dryRun) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(root, null, 2)}\n`, "utf8");
  }
  return existed ? "updated" : "installed";
}

function escapeTomlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

function hasCodexServer(configPath: string, serverName: string): boolean {
  if (!existsSync(configPath)) return false;
  const raw = readFileSync(configPath, "utf8");
  const header = `[mcp_servers.${serverName}]`;
  return raw.split(/\r?\n/u).some((line) => line.trim() === header);
}

function upsertCodexToml(
  configPath: string,
  serverName: string,
  spec:
    | { readonly kind: "stdio"; readonly command: string; readonly args: readonly string[] }
    | { readonly kind: "http"; readonly url: string },
  dryRun: boolean,
): "installed" | "updated" {
  const header = `[mcp_servers.${serverName}]`;
  const blockLines =
    spec.kind === "stdio"
      ? [
          header,
          `command = ${escapeTomlString(spec.command)}`,
          `args = [ ${spec.args.map(escapeTomlString).join(", ")} ]`,
        ]
      : [header, `url = ${escapeTomlString(spec.url)}`];
  const block = `${blockLines.join("\n")}\n`;

  const raw = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const lines = raw ? raw.split(/\r?\n/u) : [];
  const startIdx = lines.findIndex((line) => line.trim() === header);
  const existed = startIdx !== -1;

  let next: string;
  if (existed) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !/^\s*\[/u.test(lines[endIdx]!)) {
      endIdx += 1;
    }
    const before = lines.slice(0, startIdx);
    const after = lines.slice(endIdx);
    const merged = [...before, ...blockLines, ...(after.length > 0 ? ["", ...after] : [])];
    next = `${merged.join("\n").replace(/\n{3,}/gu, "\n\n").trimEnd()}\n`;
  } else {
    const trimmed = raw.trimEnd();
    next = trimmed ? `${trimmed}\n\n${block}` : block;
  }

  if (!dryRun) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, next, "utf8");
  }
  return existed ? "updated" : "installed";
}

function escapeYamlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

function hasHermesServer(configPath: string, serverName: string): boolean {
  if (!existsSync(configPath)) return false;
  const lines = readFileSync(configPath, "utf8").split(/\r?\n/u);
  let inMcp = false;
  for (const line of lines) {
    if (/^mcp_servers\s*:/u.test(line)) {
      inMcp = true;
      continue;
    }
    if (inMcp && /^\S/u.test(line) && !/^\s*#/u.test(line)) {
      inMcp = false;
    }
    if (inMcp && new RegExp(`^  ${serverName}\\s*:`, "u").test(line)) {
      return true;
    }
  }
  return false;
}

function upsertHermesYaml(
  configPath: string,
  serverName: string,
  spec:
    | { readonly kind: "stdio"; readonly command: string; readonly args: readonly string[] }
    | { readonly kind: "http"; readonly url: string },
  dryRun: boolean,
): "installed" | "updated" {
  const entryLines =
    spec.kind === "stdio"
      ? [
          `  ${serverName}:`,
          `    command: ${escapeYamlString(spec.command)}`,
          `    args:`,
          ...spec.args.map((a) => `      - ${escapeYamlString(a)}`),
        ]
      : [`  ${serverName}:`, `    url: ${escapeYamlString(spec.url)}`];

  const raw = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const lines: string[] = raw ? raw.split(/\r?\n/u) : [];
  const mcpIdx = lines.findIndex((l: string) => /^mcp_servers\s*:/u.test(l));
  let existed = false;
  let nextLines: string[];

  if (mcpIdx === -1) {
    const trimmed = raw.trimEnd();
    const block = ["mcp_servers:", ...entryLines].join("\n");
    const next = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
    if (!dryRun) {
      mkdirSync(dirname(configPath), { recursive: true });
      writeFileSync(configPath, next, "utf8");
    }
    return "installed";
  }

  // Handle inline empty map `mcp_servers: {}` or `mcp_servers: null`
  lines[mcpIdx] = "mcp_servers:";
  let sectionEnd = mcpIdx + 1;
  while (
    sectionEnd < lines.length &&
    (lines[sectionEnd]!.trim() === "" || /^\s+#/u.test(lines[sectionEnd]!) || /^\s+/u.test(lines[sectionEnd]!))
  ) {
    if (/^\S/u.test(lines[sectionEnd]!)) break;
    sectionEnd += 1;
  }

  const entryRe = new RegExp(`^  ${serverName}\\s*:`, "u");
  let entryStart = -1;
  for (let i = mcpIdx + 1; i < sectionEnd; i += 1) {
    if (entryRe.test(lines[i]!)) {
      entryStart = i;
      break;
    }
  }

  if (entryStart !== -1) {
    existed = true;
    let entryEnd = entryStart + 1;
    while (entryEnd < sectionEnd && !/^  [^\s#]/u.test(lines[entryEnd]!)) {
      entryEnd += 1;
    }
    nextLines = [...lines.slice(0, entryStart), ...entryLines, ...lines.slice(entryEnd)];
  } else {
    let insertAt = sectionEnd;
    while (insertAt > mcpIdx + 1 && lines[insertAt - 1]!.trim() === "") {
      insertAt -= 1;
    }
    nextLines = [...lines.slice(0, insertAt), ...entryLines, ...lines.slice(insertAt)];
  }

  const next = `${nextLines.join("\n").replace(/\n{3,}/gu, "\n\n").trimEnd()}\n`;
  if (!dryRun) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, next, "utf8");
  }
  return existed ? "updated" : "installed";
}

interface AgentTargetDef {
  readonly id: SupportedAgent;
  readonly label: string;
  readonly description: string;
  readonly detectPaths: readonly string[];
  readonly configPath: string;
  readonly extraConfigPath?: string;
  readonly containerKey: string;
  readonly format: "json" | "toml" | "yaml" | "opencode" | "vscode" | "zed";
  readonly note?: string;
}

function getAgentTargets(home: string): readonly AgentTargetDef[] {
  const isMac = process.platform === "darwin";
  const claudeDesktopConfig = isMac
    ? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
    : join(home, ".config", "Claude", "claude_desktop_config.json");
  const vscodeUserDir = isMac
    ? join(home, "Library", "Application Support", "Code", "User")
    : join(home, ".config", "Code", "User");
  const antigravityConfig = existsSync(join(home, ".gemini", "antigravity-cli"))
    ? join(home, ".gemini", "antigravity-cli", "mcp_config.json")
    : join(home, ".gemini", "antigravity", "mcp_config.json");
  const windsurfConfig = existsSync(join(home, ".config", "devin"))
    ? join(home, ".config", "devin", "config.json")
    : join(home, ".codeium", "windsurf", "mcp_config.json");

  return [
    {
      id: "claude",
      label: "Claude",
      description: "Add Liveboard to Claude Code, and Claude Desktop if installed",
      detectPaths: [join(home, ".claude"), join(home, ".claude.json"), dirname(claudeDesktopConfig)],
      configPath: join(home, ".claude.json"),
      extraConfigPath: claudeDesktopConfig,
      containerKey: "mcpServers",
      format: "json",
      note: "Restart Claude Code or open a new session after connecting.",
    },
    {
      id: "codex",
      label: "Codex",
      description: "Add Liveboard to Codex CLI and the Codex desktop app",
      detectPaths: [join(home, ".codex")],
      configPath: join(home, ".codex", "config.toml"),
      containerKey: "mcp_servers",
      format: "toml",
      note: "Applies to Codex CLI, the Codex app, and the IDE extension.",
    },
    {
      id: "cursor",
      label: "Cursor",
      description: "Add Liveboard to Cursor's global MCP config",
      detectPaths: [join(home, ".cursor")],
      configPath: join(home, ".cursor", "mcp.json"),
      containerKey: "mcpServers",
      format: "json",
      note: "Cursor reloads ~/.cursor/mcp.json automatically.",
    },
    {
      id: "opencode",
      label: "OpenCode",
      description: "Add Liveboard to OpenCode's user configuration",
      detectPaths: [join(home, ".config", "opencode")],
      configPath: join(home, ".config", "opencode", "opencode.json"),
      containerKey: "mcp",
      format: "opencode",
      note: "Available in every project via ~/.config/opencode/opencode.json.",
    },
    {
      id: "antigravity",
      label: "Antigravity",
      description: "Add Liveboard to Antigravity's local MCP config",
      detectPaths: [
        join(home, ".gemini", "antigravity-cli"),
        join(home, ".gemini", "antigravity"),
      ],
      configPath: antigravityConfig,
      containerKey: "mcpServers",
      format: "json",
      note: "Restart Antigravity so the new liveboard tools load.",
    },
    {
      id: "pi",
      label: "Pi",
      description: "Add Liveboard to Pi's local MCP servers",
      detectPaths: [join(home, ".pi")],
      configPath: join(home, ".pi", "agent", "mcp.json"),
      containerKey: "mcpServers",
      format: "json",
      note: "Run /reload inside a running Pi session to pick it up.",
    },
    {
      id: "gemini",
      label: "Gemini CLI",
      description: "Add Liveboard to Gemini CLI across all projects",
      detectPaths: [join(home, ".gemini")],
      configPath: join(home, ".gemini", "settings.json"),
      containerKey: "mcpServers",
      format: "json",
    },
    {
      id: "vscode",
      label: "VS Code",
      description: "Add Liveboard to VS Code & GitHub Copilot MCP servers",
      detectPaths: [vscodeUserDir, join(home, ".vscode")],
      configPath: join(vscodeUserDir, "mcp.json"),
      containerKey: "servers",
      format: "vscode",
      note: "Works with GitHub Copilot Chat and VS Code agent mode.",
    },
    {
      id: "windsurf",
      label: "Windsurf",
      description: "Add Liveboard to Windsurf / Devin Desktop",
      detectPaths: [join(home, ".codeium", "windsurf"), join(home, ".config", "devin")],
      configPath: windsurfConfig,
      containerKey: "mcpServers",
      format: "json",
    },
    {
      id: "qwen",
      label: "Qwen Code",
      description: "Add Liveboard to Qwen Code's user settings",
      detectPaths: [join(home, ".qwen")],
      configPath: join(home, ".qwen", "settings.json"),
      containerKey: "mcpServers",
      format: "json",
    },
    {
      id: "zed",
      label: "Zed",
      description: "Add Liveboard as a Zed MCP context server",
      detectPaths: [join(home, ".config", "zed")],
      configPath: join(home, ".config", "zed", "settings.json"),
      containerKey: "context_servers",
      format: "zed",
    },
    {
      id: "kiro",
      label: "Kiro",
      description: "Add Liveboard to Kiro's MCP settings",
      detectPaths: [join(home, ".kiro")],
      configPath: join(home, ".kiro", "settings", "mcp.json"),
      containerKey: "mcpServers",
      format: "json",
      note: "Kiro picks up mcp.json changes without a restart.",
    },
    {
      id: "hermes",
      label: "Hermes Agent",
      description: "Add Liveboard to Hermes Agent's mcp_servers in ~/.hermes/config.yaml",
      detectPaths: [join(home, ".hermes")],
      configPath: join(home, ".hermes", "config.yaml"),
      containerKey: "mcp_servers",
      format: "yaml",
      note: "Available in every new Hermes Agent session.",
    },
  ];
}

function buildEntryForTarget(
  target: AgentTargetDef,
  transport: "stdio" | "http",
  stdio: { command: string; args: string[] },
  httpUrl: string,
): Record<string, unknown> {
  if (target.format === "opencode") {
    return transport === "http"
      ? { type: "remote", url: httpUrl, enabled: true }
      : { type: "local", command: [stdio.command, ...stdio.args], enabled: true };
  }
  if (target.format === "vscode") {
    return transport === "http"
      ? { type: "http", url: httpUrl }
      : { type: "stdio", command: stdio.command, args: stdio.args };
  }
  if (target.format === "zed") {
    return { command: stdio.command, args: stdio.args, env: {} };
  }
  if (transport === "http") {
    return target.id === "claude" ? { type: "http", url: httpUrl } : { url: httpUrl };
  }
  return { command: stdio.command, args: stdio.args };
}

function buildManualSnippet(
  target: AgentTargetDef,
  stdio: { command: string; args: string[] },
  httpUrl: string,
): { label: string; snippet: string; deepLinkUrl?: string } {
  const cmd = shellLine([stdio.command, ...stdio.args]);
  switch (target.id) {
    case "claude":
      return {
        label: "Terminal command (Claude Code)",
        snippet: `claude mcp add --scope user ${SERVER_NAME} -- ${cmd}\n# Or Streamable HTTP:\nclaude mcp add --scope user --transport http ${SERVER_NAME} ${httpUrl}`,
      };
    case "codex":
      return {
        label: "~/.codex/config.toml or CLI",
        snippet: `codex mcp add ${SERVER_NAME} -- ${cmd}`,
      };
    case "cursor": {
      const cfg = Buffer.from(JSON.stringify(stdio), "utf8").toString("base64");
      return {
        label: "~/.cursor/mcp.json",
        snippet: JSON.stringify({ mcpServers: { [SERVER_NAME]: stdio } }, null, 2),
        deepLinkUrl: `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${encodeURIComponent(cfg)}`,
      };
    }
    case "vscode":
      return {
        label: target.configPath,
        snippet: JSON.stringify(
          { servers: { [SERVER_NAME]: { type: "stdio", ...stdio } } },
          null,
          2,
        ),
        deepLinkUrl: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER_NAME, type: "stdio", ...stdio }))}`,
      };
    case "opencode":
      return {
        label: "~/.config/opencode/opencode.json",
        snippet: JSON.stringify(
          {
            mcp: {
              [SERVER_NAME]: { type: "local", command: [stdio.command, ...stdio.args], enabled: true },
            },
          },
          null,
          2,
        ),
      };
    case "pi":
      return {
        label: "Terminal command (Pi)",
        snippet: `pi mcp add ${SERVER_NAME} -- ${cmd}`,
      };
    case "gemini":
      return {
        label: "Terminal command (Gemini CLI)",
        snippet: `gemini mcp add -s user ${SERVER_NAME} ${cmd}`,
      };
    case "zed":
      return {
        label: "~/.config/zed/settings.json",
        snippet: JSON.stringify(
          { context_servers: { [SERVER_NAME]: { ...stdio, env: {} } } },
          null,
          2,
        ),
      };
    case "hermes":
      return {
        label: "Terminal command (Hermes Agent)",
        snippet: `hermes mcp add ${SERVER_NAME} --command ${shellWord(stdio.command)} --args ${stdio.args.map(shellWord).join(" ")}\n# Or Streamable HTTP:\nhermes mcp add ${SERVER_NAME} --url ${httpUrl}`,
      };
    default:
      return {
        label: target.configPath,
        snippet: JSON.stringify({ [target.containerKey]: { [SERVER_NAME]: stdio } }, null, 2),
      };
  }
}

export function buildLiveboardConnectPrompt(opts: {
  readonly mcpUrl: string;
  readonly stdioCommand: readonly string[];
}): string {
  const cmd = shellLine(opts.stdioCommand);
  return `Connect yourself to my local Liveboard MCP server and inspect my board.

Liveboard is running locally with zero authentication:
- Streamable HTTP MCP: ${opts.mcpUrl}
- Stdio MCP command: ${cmd}

1. If you already have the \`liveboard_get_board\` tool, call it now. Otherwise add \`liveboard\` to your MCP config using the stdio command above (or the HTTP URL) and let me know if I need to restart you.
2. Call \`liveboard_get_board\` and \`liveboard_list_annotations\` to see the current screens and any open visual comments.
3. If there are no screens yet, ask which local app URL I want mapped and capture its key pages into Liveboard Pages.`;
}

function displayHomePath(filePath: string, home: string): string {
  const normalizedHome = home.endsWith("/") ? home.slice(0, -1) : home;
  if (filePath === normalizedHome) return "~";
  if (filePath.startsWith(`${normalizedHome}/`)) {
    return `~${filePath.slice(normalizedHome.length)}`;
  }
  return filePath;
}

export function inspectLiveboardAgentConnections(opts: {
  readonly serverUrl: string;
  readonly mcpUrl: string;
  readonly dataDir?: string;
  readonly homeDir?: string;
  readonly cliPath?: string;
}): AgentConnectionsStatus {
  const home = opts.homeDir ?? homedir();
  const cliPath = opts.cliPath ?? DEFAULT_CLI_PATH;
  const stdio = buildStdioSpec(cliPath, opts.dataDir);
  const stdioCommand = [stdio.command, ...stdio.args];
  const targets = getAgentTargets(home);

  const agents: AgentConnectionInfo[] = targets.map((t) => {
    const detected = t.detectPaths.some((p) => existsSync(p));
    const connected =
      t.format === "toml"
        ? hasCodexServer(t.configPath, SERVER_NAME)
        : t.format === "yaml"
          ? hasHermesServer(t.configPath, SERVER_NAME)
          : hasNestedKey(readJsonSafe(t.configPath), t.containerKey, SERVER_NAME) ||
            (t.extraConfigPath
              ? hasNestedKey(readJsonSafe(t.extraConfigPath), t.containerKey, SERVER_NAME)
              : false);
    const manual = buildManualSnippet(t, stdio, opts.mcpUrl);
    return {
      id: t.id,
      label: t.label,
      description: t.description,
      detected,
      connected,
      canAutoInstall: true,
      configPath: displayHomePath(t.configPath, home),
      manualLabel: manual.label.startsWith("/") ? displayHomePath(manual.label, home) : manual.label,
      manualSnippet: manual.snippet,
      deepLinkUrl: manual.deepLinkUrl ?? null,
      note: t.note,
    };
  });

  agents.push({
    id: "other",
    label: "Other agents",
    description: "Connect any MCP-compatible agent over Streamable HTTP or stdio",
    detected: false,
    connected: false,
    canAutoInstall: false,
    configPath: null,
    manualLabel: "Streamable HTTP URL & stdio command",
    manualSnippet: `Streamable HTTP (2026-07-28 & 2025-11-25):\n${opts.mcpUrl}\n\nStdio command:\n${shellLine(stdioCommand)}`,
    deepLinkUrl: null,
    note: "Zero authentication required locally on 127.0.0.1.",
  });

  return {
    serverUrl: opts.serverUrl,
    mcpUrl: opts.mcpUrl,
    stdioCommand,
    connectPrompt: buildLiveboardConnectPrompt({ mcpUrl: opts.mcpUrl, stdioCommand }),
    agents,
  };
}

export function installLiveboardMcp(options: InstallMcpOptions): InstallMcpResult[] {
  const home = options.homeDir ?? homedir();
  const cliPath = options.cliPath ?? DEFAULT_CLI_PATH;
  const httpUrl = (options.httpUrl ?? "http://127.0.0.1:47910/mcp").replace(/\/+$/u, "");
  const stdio = buildStdioSpec(cliPath, options.dataDir);
  const dryRun = options.dryRun === true;

  const targets = getAgentTargets(home);
  const selected =
    options.agents === "auto"
      ? targets
      : targets.filter((t) => options.agents.includes(t.id));

  const results: InstallMcpResult[] = [];

  for (const target of selected) {
    if (options.agents === "auto" && !target.detectPaths.some((p) => existsSync(p))) {
      results.push({
        agent: target.id,
        configPath: target.configPath,
        status: "skipped",
        reason: "Agent not detected on this computer",
      });
      continue;
    }

    if (target.format === "toml") {
      const status = upsertCodexToml(
        target.configPath,
        SERVER_NAME,
        options.transport === "http"
          ? { kind: "http", url: httpUrl }
          : { kind: "stdio", command: stdio.command, args: stdio.args },
        dryRun,
      );
      results.push({ agent: target.id, configPath: target.configPath, status });
      continue;
    }

    if (target.format === "yaml") {
      const status = upsertHermesYaml(
        target.configPath,
        SERVER_NAME,
        options.transport === "http"
          ? { kind: "http", url: httpUrl }
          : { kind: "stdio", command: stdio.command, args: stdio.args },
        dryRun,
      );
      results.push({ agent: target.id, configPath: target.configPath, status });
      continue;
    }

    const entry = buildEntryForTarget(target, options.transport, stdio, httpUrl);
    const status = upsertNestedJsonConfig(
      target.configPath,
      target.containerKey,
      SERVER_NAME,
      entry,
      dryRun,
    );

    // For Claude, also update Claude Desktop config if Claude Desktop is already installed on disk.
    if (target.extraConfigPath && existsSync(dirname(target.extraConfigPath))) {
      upsertNestedJsonConfig(
        target.extraConfigPath,
        target.containerKey,
        SERVER_NAME,
        buildEntryForTarget(target, "stdio", stdio, httpUrl),
        dryRun,
      );
    }

    results.push({ agent: target.id, configPath: target.configPath, status });
  }

  return results;
}
