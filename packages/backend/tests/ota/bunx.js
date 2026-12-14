// Forward the publisher's exact CLI arguments to the local convex-test instance.
const response = await fetch(process.env.OTA_TEST_SERVER, {
  method: "POST",
  body: JSON.stringify(process.argv.slice(2)),
});
const output = await response.text();
if (!response.ok) throw new Error(output);
process.stdout.write(output);
