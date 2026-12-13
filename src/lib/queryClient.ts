import { QueryClient } from "@tanstack/react-query";
import { registerSessionReset } from "@/session/lifecycle";

export const queryClient = new QueryClient();

registerSessionReset("query-cache", () => {
  queryClient.clear();
});
