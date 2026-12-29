import { createHash } from "node:crypto";
import { createVitest } from "vitest/node";

const shard = process.argv[2];
if (shard !== "1" && shard !== "2") {
  throw new Error("Expected bot-play shard 1 or 2");
}

const vitest = await createVitest("test", {
  config: "vitest.integration.config.ts",
  watch: false,
});
try {
  const { testModules, unhandledErrors } = await vitest.collect(
    ["tests/integration/bot-play.test.ts"],
    { staticParse: false },
  );
  const [module] = testModules;
  const errors = [...unhandledErrors, ...(module?.errors() ?? [])];
  if (errors.length)
    throw new AggregateError(errors, "Bot-play collection failed");

  // Hash the expanded full names so both runners agree even if collection order changes.
  const selected = [...(module?.children.allTests() ?? [])].filter((test) => {
    const firstByte = createHash("sha256").update(test.fullName).digest()[0];
    return (
      test.result().state !== "skipped" && (firstByte % 2) + 1 === Number(shard)
    );
  });
  if (!selected.length)
    throw new Error(`No bot-play tests found for shard ${shard}`);

  await vitest.standalone();
  await vitest.runTestSpecifications([module.toTestSpecification(selected)]);
} finally {
  await vitest.close();
}
