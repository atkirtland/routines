/* Load expression modules and assets from the Obsidian vault. */
(function (read) {
  return {
    read,
    async load(name) {
      const source = await read(name);
      // Obsidian may expose CommonJS globals. Evaluate the vault copy in
      // browser mode so it cannot resolve relative modules through Node.
      const factory = new Function("module", "return (\n" + source + "\n);")();
      if (typeof factory !== "function") throw new Error(`Invalid runner module: ${name}`);
      return factory;
    },
  };
})
