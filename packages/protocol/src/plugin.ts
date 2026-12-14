import { z } from "zod";

export const pluginId = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/)
  .refine(id => !/^(?:local|storage|memory|retrieval|continuity|con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id));

const relativeFile = z.string().max(240).refine(path =>
  path.split("/").every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) &&
    !part.endsWith(".") && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part)));
export const capabilitySchema = z.enum(["model.generate", "source.experience"]);
const dependency = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/).max(100);
const permission = z.enum(["model.invoke", "source.read", "experience.submit", "network", "credentials", "process"]);
const unique = (values: string[]) => new Set(values).size === values.length;

export const manifestSchema = z.strictObject({
  protocolVersion: z.literal(1),
  id: pluginId,
  name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  version: z.string().max(80).regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
  runtime: z.enum(["node", "python"]),
  entry: relativeFile,
  files: z.array(relativeFile).max(40).refine(unique).default([]),
  provides: z.array(capabilitySchema).min(1).max(2).refine(unique),
  requires: z.array(dependency).max(32).refine(unique).default([]),
  permissions: z.array(permission).max(6).refine(unique),
}).refine(m => {
  if (m.runtime === "node" ? !/\.(?:mjs|js|ts)$/.test(m.entry) : !m.entry.endsWith(".py")) return false;
  if (m.provides.includes("model.generate") && !m.permissions.includes("model.invoke")) return false;
  if (m.provides.includes("source.experience") &&
      (!m.permissions.includes("source.read") || !m.permissions.includes("experience.submit"))) return false;
  if (!m.provides.includes("model.generate") && m.permissions.includes("model.invoke")) return false;
  if (!m.provides.includes("source.experience") &&
      (m.permissions.includes("source.read") || m.permissions.includes("experience.submit"))) return false;
  return unique(["plugin.json", m.entry, ...m.files].map(path => path.toLowerCase()));
});

export type Manifest = z.infer<typeof manifestSchema>;
export type Capability = Manifest["provides"][number];
