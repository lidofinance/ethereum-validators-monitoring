describe('METRICS_PREFIX', () => {
  const name = process.env.npm_package_name;

  afterEach(() => {
    if (name === undefined) delete process.env.npm_package_name;
    else process.env.npm_package_name = name;
  });

  const prefix = async () => {
    jest.resetModules();
    return (await import('./prometheus.constants')).METRICS_PREFIX;
  };

  it('is the same whether a package manager or node itself started the process', async () => {
    process.env.npm_package_name = 'ethereum-validators-monitoring';
    expect(await prefix()).toBe('ethereum_validators_monitoring_');

    delete process.env.npm_package_name;
    expect(await prefix()).toBe('ethereum_validators_monitoring_');
  });
});
