import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';

interface IStatement {
  Sid: string;
  Action: string | string[];
  Resource: string | string[];
  Condition?: Record<string, Record<string, unknown>>;
}

interface IPolicyDocument {
  Statement: IStatement[];
}

interface IDeployRoleTemplate {
  Resources: {
    LambdaBoundary: {
      Properties: { ManagedPolicyName: string; PolicyDocument: IPolicyDocument };
    };
    DeployRole: {
      Properties: { Policies: { PolicyDocument: IPolicyDocument }[] };
    };
  };
}

const read = (file: string): string =>
  readFileSync(join(__dirname, '../..', file), 'utf8');

// js-yaml rejects CloudFormation's short tags, so `!Sub x` is read as `x`.
const template = load(
  read('infra/deploy-role.yml').replace(/!(Sub|Ref|GetAtt|If|Not|Equals) ?/g, ''),
) as IDeployRoleTemplate;
const serverless = load(read('serverless.yml')) as {
  params: Record<string, { lambdaBoundary: string }>;
  provider: { iam: { role: { statements: { Action: string[] }[] } } };
};

const boundary = template.Resources.LambdaBoundary.Properties;
const deploy =
  template.Resources.DeployRole.Properties.Policies[0].PolicyDocument.Statement;
const actionsOf = (statements: IStatement[]): string[] =>
  statements.flatMap((s) => s.Action);

describe('infra/deploy-role.yml permissions boundary', () => {
  it.each(['staging', 'production'])('has the name %s gives its function role', (stage) => {
    expect(boundary.ManagedPolicyName.replace('${Stage}', stage)).toBe(
      serverless.params[stage].lambdaBoundary,
    );
  });

  it('allows every action the functions are granted, which it would otherwise block at runtime', () => {
    const granted = serverless.provider.iam.role.statements.flatMap(
      (s) => s.Action,
    );
    const frameworkLogging = [
      'logs:CreateLogGroup',
      'logs:CreateLogStream',
      'logs:PutLogEvents',
    ];

    expect(actionsOf(boundary.PolicyDocument.Statement)).toEqual(
      expect.arrayContaining([...granted, ...frameworkLogging]),
    );
  });

  it('never lets a function manage permissions or assume a role', () => {
    for (const action of actionsOf(boundary.PolicyDocument.Statement)) {
      expect(action).not.toMatch(/^(iam|sts):|\*/);
    }
  });
});

describe('infra/deploy-role.yml deploy policy', () => {
  it('changes the function role only while the boundary is on it', () => {
    const roleWrites = deploy.filter((s) =>
      [s.Action].flat().some((a) => /^iam:(Create|Put|Delete|Update|Attach|Detach)/.test(a)),
    );

    expect(roleWrites.map((s) => s.Sid).sort()).toEqual([
      'FunctionRoleWriteInsideBoundary',
      'ServiceLinkedRoles',
    ]);
    expect(
      roleWrites.find((s) => s.Sid === 'FunctionRoleWriteInsideBoundary')
        ?.Condition,
    ).toEqual({ StringEquals: { 'iam:PermissionsBoundary': 'LambdaBoundary' } });
    expect(actionsOf(deploy)).not.toContain('iam:DeleteRolePermissionsBoundary');
  });

  it('cannot delete the stack, its tables, its bucket or its user pool', () => {
    for (const action of [
      'cloudformation:DeleteStack',
      'cognito-idp:DeleteUserPool',
      'dynamodb:DeleteTable',
      's3:DeleteBucket',
    ]) {
      expect(actionsOf(deploy)).not.toContain(action);
    }
  });

  it('can create the request log and send it to its own log group', () => {
    const allowed = (action: string) =>
      deploy.filter((s) => [s.Action].flat().includes(action)).flatMap((s) => s.Resource);

    for (const action of ['CreateLogDelivery', 'UpdateLogDelivery', 'GetLogDelivery', 'ListLogDeliveries', 'DeleteLogDelivery', 'PutResourcePolicy', 'DescribeResourcePolicies']) {
      expect(allowed(`logs:${action}`)).toEqual(['*']);
    }
    for (const action of ['CreateLogGroup', 'PutRetentionPolicy', 'TagResource']) {
      expect(allowed(`logs:${action}`)).toContain(
        'arn:aws:logs:${AWS::Region}:${AWS::AccountId}:log-group:/aws/http-api/vistaq-${Stage}',
      );
    }
  });

  it('can set up the backups, and the alarms of its own stage only', () => {
    const arn = (service: string, name: string) =>
      `arn:aws:${service}:\${AWS::Region}:\${AWS::AccountId}:${name}`;
    const resources = {
      'dynamodb:UpdateContinuousBackups': arn('dynamodb', 'table/${TablePrefix}*'),
      'logs:PutMetricFilter': arn('logs', 'log-group:/aws/lambda/vistaq-${Stage}-*'),
      'logs:DescribeMetricFilters': arn('logs', 'log-group:/aws/lambda/vistaq-${Stage}-*'),
      'cloudwatch:PutMetricAlarm': arn('cloudwatch', 'alarm:vistaq-${Stage}-*'),
      'cloudwatch:DescribeAlarms': arn('cloudwatch', 'alarm:vistaq-${Stage}-*'),
      'cloudwatch:TagResource': arn('cloudwatch', 'alarm:vistaq-${Stage}-*'),
      'sns:CreateTopic': arn('sns', 'vistaq-${Stage}-*'),
      'sns:Subscribe': arn('sns', 'vistaq-${Stage}-*'),
      'sns:TagResource': arn('sns', 'vistaq-${Stage}-*'),
    };

    for (const [action, resource] of Object.entries(resources)) {
      expect(
        deploy.filter((s) => [s.Action].flat().includes(action)).map((s) => s.Resource),
        action,
      ).toEqual([resource]);
    }
  });

  it('uses no wildcard beyond reading function and bucket settings', () => {
    expect(actionsOf(deploy).filter((a) => a.includes('*'))).toEqual([
      'lambda:Get*',
      's3:Get*Configuration',
      's3:GetBucket*',
    ]);
  });
});
