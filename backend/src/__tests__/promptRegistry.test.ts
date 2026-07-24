import { buildComposerPrompt, buildPlannerPrompt, getLlmReleaseManifest } from "../llm/promptRegistry";

describe("prompt registry", () => {
  test("exposes a versioned prompt and model manifest", () => {
    const manifest = getLlmReleaseManifest();

    expect({
      promptSetVersion: manifest.promptSetVersion,
      modelConfigVersion: manifest.modelConfigVersion,
      prompts: manifest.prompts.map((prompt) => ({
        promptId: prompt.promptId,
        promptVersion: prompt.promptVersion,
        promptTemplateHash: prompt.promptTemplateHash
      }))
    }).toMatchInlineSnapshot(`
{
  "modelConfigVersion": "azure-gpt-4o-2024-10-21.1",
  "promptSetVersion": "2026-04-07.1",
  "prompts": [
    {
      "promptId": "planner",
      "promptTemplateHash": "78df76bc614f",
      "promptVersion": "2.1.0",
    },
    {
      "promptId": "planner_correction",
      "promptTemplateHash": "d00c1ec4a950",
      "promptVersion": "1.1.0",
    },
    {
      "promptId": "general",
      "promptTemplateHash": "ff91f0e81c46",
      "promptVersion": "1.1.0",
    },
    {
      "promptId": "composer",
      "promptTemplateHash": "15cdc80f88eb",
      "promptVersion": "2.0.0",
    },
  ],
}
`);
  });

  test("renders planner and composer prompts with stable metadata", () => {
    const plannerPrompt = buildPlannerPrompt("fctDTCCode: [VIN(String)]", "registry context");
    const composerPrompt = buildComposerPrompt();

    expect(plannerPrompt.metadata.promptId).toBe("planner");
    expect(plannerPrompt.text).toContain("APPROVED SCHEMA");
    expect(plannerPrompt.text).toContain("registry context");

    expect(composerPrompt.metadata.promptId).toBe("composer");
    expect(composerPrompt.text).toContain("ABSOLUTE RULES:");
  });
});