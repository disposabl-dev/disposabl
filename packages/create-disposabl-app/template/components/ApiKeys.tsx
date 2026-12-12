import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { makeFunctionReference as ref } from "convex/server";

type Key = { id: string; name: string };
const list = ref<"query", {}, Key[]>("platformKeys:listConnections");
const create = ref<"action", { name: string }, { id: string; apiKey: string }>("platformKeys:createApiKey");
const revoke = ref<"mutation", { id: string }, boolean>("platformKeys:revokeConnection");

export default function ApiKeys() {
  const connections = useQuery(list);
  const issue = useAction(create);
  const remove = useMutation(revoke);
  const [key, setKey] = useState("");
  const [pending, setPending] = useState(false);
  async function update(id?: string) {
    setPending(true);
    setKey("");
    try {
      if (id) await remove({ id });
      else setKey((await issue({ name: "Personal key" })).apiKey);
    } catch {
      setKey("Could not update keys. Try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section>
      <button disabled={pending} onClick={() => void update()}>Create API key</button>
      {key && <p>{key}</p>}
      {connections?.map(({ id, name }) => (
        <button key={id} disabled={pending} onClick={() => void update(id)}>
          Revoke {name} ({id.slice(-6)})
        </button>
      ))}
    </section>
  );
}
