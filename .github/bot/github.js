// Talks to GitHub's API. Anything unexpected throws.

export function client({ token, repo }) {
  const request = async (method, path, body) => {
    const response = await fetch(`https://api.github.com/${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`${response.status} from ${method} ${path}`);
    return response.json();
  };
  const [owner, name] = repo.split("/");
  return {
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    rest: (method, path, body) => request(method, `repos/${repo}/${path}`, body),
    /** Throws on a partial answer too, since what's missing could be a message already sent. */
    async graphql(query, variables = {}) {
      const { data, errors } = await request("POST", "graphql", {
        query,
        variables: { owner, name, ...variables },
      });
      if (errors || !data?.repository) throw new Error(`GraphQL: ${JSON.stringify(errors)}`);
      return data.repository;
    },
  };
}
