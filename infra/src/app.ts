import { App, DefaultStackSynthesizer, Tags } from 'aws-cdk-lib';
import { settingsFromContext } from './settings.ts';
import { ConsoleStack } from './stack.ts';

const app = new App();
const s = settingsFromContext((k) => app.node.tryGetContext(k));
const region = (app.node.tryGetContext('region') as string | undefined) ?? 'ap-south-1';

new ConsoleStack(app, `kgp-console-${s.stage}`, s, {
  stackName: `kgp-console-${s.stage}`,
  env: { region, ...(process.env.CDK_DEFAULT_ACCOUNT ? { account: process.env.CDK_DEFAULT_ACCOUNT } : {}) },
  description: 'KGP Inovation Unified IoT Console (new resources only; does not touch existing IoT things, certificates, policies or rules)',
  // The CDK's own bootstrap resources use this qualifier too: cdk bootstrap --qualifier kgpconsole
  synthesizer: new DefaultStackSynthesizer({ qualifier: 'kgpconsole' }),
  terminationProtection: true,
});
Tags.of(app).add('project', 'kgp-console');
Tags.of(app).add('stage', s.stage);
