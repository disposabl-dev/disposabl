import { describe, expect, spyOn, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  PlayApiError,
  assertPlayOk,
  classifyPlayReportingError,
  createPlayClients,
  mergePlayTrackRolloutRelease,
  toPlayApiError,
} from "./index";

describe("Google Play Developer Reporting validation classification", () => {
  const creds = {
    client_email: "svc@demo-project.iam.gserviceaccount.com",
    project_id: "demo-project",
  };

  test("extracts SERVICE_DISABLED reason and direct GCP activation URL", () => {
    const err = {
      response: {
        status: 403,
        data: {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message:
              "Google Play Developer Reporting API has not been used in project 821525487175 before or it is disabled.",
            details: [
              {
                reason: "SERVICE_DISABLED",
                metadata: {
                  service: "playdeveloperreporting.googleapis.com",
                  activationUrl:
                    "https://console.developers.google.com/apis/api/playdeveloperreporting.googleapis.com/overview?project=821525487175",
                },
              },
            ],
          },
        },
      },
    };

    const res = classifyPlayReportingError(err, creds);
    expect(res.errorCode).toBe("REPORTING_API_DISABLED");
    expect(res.enableApiUrl).toBe(
      "https://console.developers.google.com/apis/api/playdeveloperreporting.googleapis.com/overview?project=821525487175",
    );
    expect(res.errorMessage).toContain("demo-project");
  });

  test("distinguishes Play Console permission errors when Reporting API is enabled", () => {
    const err = {
      response: {
        status: 403,
        data: {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: "The caller does not have permission",
          },
        },
      },
    };

    const res = classifyPlayReportingError(err, creds);
    expect(res.errorCode).toBe("REPORTING_PERMISSION_DENIED");
    expect(res.enableApiUrl).toBeUndefined();
    expect(res.errorMessage).toContain(creds.client_email);
  });

  test("assertPlayOk unwraps valid payloads and throws PlayApiError on empty or error responses", () => {
    expect(assertPlayOk({ status: 200, data: { id: "edit-1" } }, "edits.insert")).toEqual({
      id: "edit-1",
    });
    expect(() => assertPlayOk({ status: 503, data: null }, "edits.insert")).toThrow(PlayApiError);
    expect(() => assertPlayOk({ status: 204, data: "" as unknown as Record<string, unknown> }, "edits.insert")).toThrow(PlayApiError);
    expect(() => assertPlayOk({ status: 200, data: "<html>bad gateway</html>" as unknown as Record<string, unknown> }, "edits.details.get")).toThrow(PlayApiError);
    expect(() => assertPlayOk({ status: 200, data: undefined }, "edits.details.get")).toThrow(
      PlayApiError,
    );

    const apiErr = toPlayApiError({ response: { status: 404, data: { error: { message: "Not found" } } } }, "Play sync");
    expect(apiErr).toBeInstanceOf(PlayApiError);
    expect(apiErr.status).toBe(404);
    expect(apiErr.message).toBe("Play sync: Not found");
  });

  test("createPlayClients uses non-deprecated JWT auth without console warnings", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const json = JSON.stringify({
      type: "service_account",
      project_id: "demo-project",
      client_email: "svc@demo-project.iam.gserviceaccount.com",
      private_key: pem,
    });
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const clients = createPlayClients(json);
      expect(clients.credentials.project_id).toBe("demo-project");
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("mergePlayTrackRolloutRelease strips userFraction when completing or drafting a rollout, and keeps it on halted/inProgress", () => {
    const existing = {
      versionCodes: ["42"],
      status: "inProgress",
      userFraction: 0.25,
      releaseNotes: [{ language: "en-US", text: "Notes" }],
    };

    const completed = mergePlayTrackRolloutRelease(existing, { status: "completed" }, "production");
    expect(completed.status).toBe("completed");
    expect("userFraction" in completed).toBe(false);
    expect(completed.userFraction).toBeUndefined();
    expect(completed.versionCodes).toEqual(["42"]);

    const halted = mergePlayTrackRolloutRelease(existing, { status: "halted" }, "production");
    expect(halted.status).toBe("halted");
    expect(halted.userFraction).toBe(0.25);

    const bumped = mergePlayTrackRolloutRelease(
      existing,
      { status: "inProgress", userFraction: 0.5 },
      "production",
    );
    expect(bumped.userFraction).toBe(0.5);

    const created = mergePlayTrackRolloutRelease(
      undefined,
      { status: "completed", versionCodes: ["43"], userFraction: 0.25 },
      "production",
    );
    expect(created.status).toBe("completed");
    expect("userFraction" in created).toBe(false);
    expect(created.versionCodes).toEqual(["43"]);
  });
});
