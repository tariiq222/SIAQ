import { defineConfig } from "orval";

const publicOperationOverride = {
  mutator: {
    path: "./src/api/mutator.ts",
    name: "siyaqPublicFetch",
  },
};

export default defineConfig({
  siyaq: {
    input: {
      target: "./docs/openapi.yaml",
    },
    output: {
      target: "./src/api/generated/endpoints.ts",
      schemas: "./src/api/generated/models",
      mode: "single",
      client: "react-query",
      httpClient: "fetch",
      clean: true,
      baseUrl: "/api/v1",
      headers: true,
      urlEncodeParameters: true,
      override: {
        mutator: {
          path: "./src/api/mutator.ts",
          name: "siyaqFetch",
        },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        operations: {
          registerUser: publicOperationOverride,
          loginUser: publicOperationOverride,
          beginGoogleOAuth: publicOperationOverride,
          completeGoogleOAuth: publicOperationOverride,
          requestPasswordReset: publicOperationOverride,
          resetPassword: publicOperationOverride,
          verifyEmail: publicOperationOverride,
          getPublicPresentation: publicOperationOverride,
          moyasarWebhook: publicOperationOverride,
          listPresentationTypes: publicOperationOverride,
          listBillingPlans: publicOperationOverride,
          listTopupPackages: publicOperationOverride,
          mcpManifest: publicOperationOverride,
          mcpListPresentationTypes: publicOperationOverride,
          mcpGetPricing: publicOperationOverride,
          mcpGenerateSampleOutline: publicOperationOverride,
        },
      },
    },
    hooks: {
      afterAllFilesWrite: "prettier --write ./src/api/generated --log-level error",
    },
  },
});
