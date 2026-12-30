import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';

import { TABLE_NAMES } from '@src/constants/tables';

interface IRoute {
  httpApi?: { method: string; path: string; authorizer?: { name: string } };
  stream?: {
    type: string;
    arn: { 'Fn::GetAtt': [string, string] };
    startingPosition: string;
    functionResponseType: string;
    bisectBatchOnFunctionError: boolean;
    destinations?: { onFailure?: unknown };
  };
  sqs?: { arn: unknown; functionResponseType: string };
}

interface IIndex {
  IndexName: string;
  KeySchema: { AttributeName: string; KeyType: string }[];
}

interface IResource {
  Type: string;
  Condition?: string;
  Properties: Record<string, any> & {
    TableName?: string;
    KeySchema?: { AttributeName: string; KeyType: string }[];
    GlobalSecondaryIndexes?: IIndex[];
  };
}

interface IServerlessConfig {
  params: Record<string, Record<string, unknown>>;
  provider: {
    logRetentionInDays: number;
    logs: { httpApi: { format: string } };
    environment: Record<string, unknown>;
    httpApi: {
      cors: Record<string, unknown>;
      authorizers: Record<string, unknown>;
    };
    iam: { role: { statements: { Action: string[]; Resource: unknown }[] } };
  };
  functions: Record<string, { handler: string; events?: IRoute[] }>;
  resources: {
    Conditions: Record<string, unknown>;
    extensions: Record<string, { Properties: Record<string, unknown> }>;
    Resources: Record<string, IResource>;
  };
}

const source = readFileSync(join(__dirname, '../../serverless.yml'), 'utf8');
const config = load(source) as IServerlessConfig;

const { Resources } = config.resources;
const routes = (config.functions.api.events ?? []).filter((e) => e.httpApi);
const label = (route: IRoute): string =>
  `${route.httpApi!.method} ${route.httpApi!.path}`;
const indexNames = (table: IResource): string[] =>
  (table.Properties.GlobalSecondaryIndexes ?? []).map((i) => i.IndexName);
const tables = Object.values(Resources).filter(
  (r) => r.Type === 'AWS::DynamoDB::Table',
);

describe('serverless.yml stage configuration', () => {
  it('passes the function only the stage-scoped values the code reads', () => {
    expect(Object.keys(config.provider.environment).sort()).toEqual([
      'COGNITO_CLIENT_ID',
      'COGNITO_USER_POOL_ID',
      'ETL_API_KEY',
      'ETL_SERVICE_URL',
      'REPORTS_BUCKET',
      'STATS_QUEUE_URL',
      'TABLE_PREFIX',
    ]);
    expect(config.provider.environment.TABLE_PREFIX).toBe(
      '${param:tablePrefix}',
    );
  });

  it('reads the ETL URL and key from the stage SSM parameters, empty when missing', () => {
    expect(config.provider.environment.ETL_SERVICE_URL).toBe(
      "${ssm:/vistaq/${sls:stage}/etl-service-url, ''}",
    );
    expect(config.provider.environment.ETL_API_KEY).toBe(
      "${ssm:/vistaq/${sls:stage}/etl-api-key, ''}",
    );
  });

  it('takes nothing from the environment of the deploying machine', () => {
    expect(source).not.toContain('${env:');
  });

  it('prefixes tables per stage', () => {
    expect(config.params.default.tablePrefix).toBe('${sls:stage}_vistaq_');
    expect(config.params.staging.tablePrefix).toBe('stg_vistaq_');
    expect(config.params.production.tablePrefix).toBe('prod_vistaq_');
  });

  it('gives staging and production their own API domain and certificate', () => {
    const { dev, staging, production } = config.params;

    expect(staging.apiDomainName).toBe('stg-apiv2.vistaq.co');
    expect(production.apiDomainName).toBe('api.vistaq.co');
    for (const stage of [staging, production]) {
      expect(stage.apiCertificateArn).toMatch(
        /^arn:aws:acm:ap-southeast-5:\d+:certificate\//,
      );
    }
    expect(production.apiCertificateArn).not.toBe(staging.apiCertificateArn);
    expect(dev.apiDomainName).toBeUndefined();
    expect(Resources.ApiDomainName.Condition).toBe('HasApiDomain');
    expect(Resources.ApiDomainMapping.Condition).toBe('HasApiDomain');
  });
});

describe('serverless.yml permissions boundary', () => {
  it('caps the function role on staging and production, and leaves dev without one', () => {
    const { dev, staging, production } = config.params;

    expect(production.lambdaBoundary).toBe('vistaq-production-lambda-boundary');
    expect(staging.lambdaBoundary).toBe('vistaq-staging-lambda-boundary');
    expect(dev.lambdaBoundary).toBeUndefined();
    expect(config.resources.Conditions.HasLambdaBoundary).toEqual({
      'Fn::Not': [{ 'Fn::Equals': ["${param:lambdaBoundary, ''}", ''] }],
    });
    expect(config.resources.extensions.IamRoleLambdaExecution).toEqual({
      Properties: {
        PermissionsBoundary: {
          'Fn::If': [
            'HasLambdaBoundary',
            "arn:aws:iam::${aws:accountId}:policy/${param:lambdaBoundary, ''}",
            { Ref: 'AWS::NoValue' },
          ],
        },
      },
    });
  });
});

describe('serverless.yml logs', () => {
  it('logs each API request with its correlation id, and nothing that identifies the caller', () => {
    expect(JSON.parse(config.provider.logs.httpApi.format)).toEqual({
      correlationId: '$context.requestId',
      time: '$context.requestTime',
      method: '$context.httpMethod',
      path: '$context.path',
      status: '$context.status',
      durationMs: '$context.responseLatency',
    });
  });

  it('keeps every log for 30 days', () => {
    expect(config.provider.logRetentionInDays).toBe(30);
  });
});

describe('serverless.yml functions', () => {
  it('serves HTTP from one API function and runs the rest from streams and the queue', () => {
    expect(Object.keys(config.functions).sort()).toEqual([
      'api',
      'awardPoints',
      'statsRecompute',
      'statsStream',
    ]);
    for (const name of ['awardPoints', 'statsStream', 'statsRecompute']) {
      expect(
        (config.functions[name].events ?? []).some((e) => e.httpApi),
      ).toBe(false);
    }
  });

  it('reads the streams from the start, reports failed records and keeps what still fails', () => {
    const streams = [
      ...(config.functions.awardPoints.events ?? []),
      ...(config.functions.statsStream.events ?? []),
    ].map((e) => e.stream!);

    expect(streams.map((s) => s.arn['Fn::GetAtt'][0]).sort()).toEqual([
      'CoachingAttendanceTable',
      'ProspectsTable',
      'ProspectsTable',
    ]);
    for (const stream of streams) {
      expect(stream.startingPosition).toBe('TRIM_HORIZON');
      expect(stream.functionResponseType).toBe('ReportBatchItemFailures');
      expect(stream.bisectBatchOnFunctionError).toBe(true);
      expect(stream.destinations?.onFailure).toBeDefined();
    }
    expect(config.functions.statsRecompute.events?.[0].sqs?.functionResponseType).toBe(
      'ReportBatchItemFailures',
    );
  });

  it('scopes every IAM statement to named resources', () => {
    const statements = config.provider.iam.role.statements;

    for (const statement of statements) {
      expect(JSON.stringify(statement.Resource)).not.toBe('"*"');
    }
    const tableAccess = statements.filter((s) =>
      s.Action.includes('dynamodb:GetItem'),
    );
    expect(tableAccess).toHaveLength(1);
    expect(tableAccess[0].Resource).toEqual([
      'arn:aws:dynamodb:${aws:region}:${aws:accountId}:table/${param:tablePrefix}*',
    ]);
  });

  it('lets the function list the reports bucket, so a missing file reads as 404', () => {
    const listing = config.provider.iam.role.statements.filter((s) =>
      s.Action.includes('s3:ListBucket'),
    );
    expect(listing).toEqual([
      {
        Effect: 'Allow',
        Action: ['s3:ListBucket'],
        Resource: [{ 'Fn::GetAtt': ['ReportsBucket', 'Arn'] }],
      },
    ]);
  });
});

describe('serverless.yml gateway routes', () => {
  it('leaves only the intended routes without an authorizer', () => {
    const unauthenticated = routes
      .filter((route) => !route.httpApi!.authorizer)
      .map(label)
      .sort();

    expect(unauthenticated).toEqual(
      [
        'GET /health',
        'GET /openapi.yaml',
        'POST /api/auth/register',
        'POST /api/auth/login',
        'POST /api/auth/login/verify',
        'ANY /api/public/{proxy+}',
        'GET /api/events/{eventId}/public',
        'ANY /api/internal/{proxy+}',
        'POST /api/reports/ingest',
        'POST /api/reports/jobs/{reference}/complete',
        'OPTIONS /{proxy+}',
      ].sort(),
    );
  });

  it('protects the catch-all route with the Cognito authorizer', () => {
    const catchAll = routes.find((r) => label(r) === 'ANY /{proxy+}');

    expect(catchAll?.httpApi!.authorizer?.name).toBe('cognito');
    expect(Object.keys(config.provider.httpApi.authorizers)).toEqual([
      'cognito',
    ]);
  });

  it('answers CORS at the HTTP API from each deployable stage origins', () => {
    expect(config.provider.httpApi.cors).toMatchObject({
      allowedOrigins: '${param:allowedOrigins}',
      allowedHeaders: ['Authorization', 'Content-Type'],
      allowCredentials: true,
    });
    expect(config.params.dev.allowedOrigins).toEqual(['http://localhost:5173']);
    expect(config.params.staging.allowedOrigins).toContain(
      'https://stg-appv2.vistaq.co',
    );
    expect(config.params.production.allowedOrigins).toEqual([
      'https://app.vistaq.co',
    ]);
  });

  it("lets the frontend's code read a call's correlation id, also when the gateway refuses it", () => {
    expect(config.provider.httpApi.cors.exposedResponseHeaders).toEqual([
      'apigw-requestid',
      'x-correlation-id',
    ]);
  });
});

describe('serverless.yml reports bucket', () => {
  it('accepts browser upload posts from the stage frontend origins', () => {
    expect(Resources.ReportsBucket.Properties.CorsConfiguration).toEqual({
      CorsRules: [
        {
          AllowedMethods: ['POST'],
          AllowedOrigins: '${param:allowedOrigins}',
          AllowedHeaders: ['*'],
          MaxAge: 3600,
        },
      ],
    });
  });
});

describe('serverless.yml data tables', () => {
  const { UsersTable, AgentCodesTable, GroupTrainersTable } = Resources;

  it('declares one table per base name, named from the stage prefix', () => {
    expect(tables.map((t) => t.Properties.TableName).sort()).toEqual(
      TABLE_NAMES.map((name) => `\${param:tablePrefix}${name}`).sort(),
    );
  });

  it('gives Users a byGroup, byRoleStatus and byAgentCode index keyed by id', () => {
    expect(UsersTable.Properties.KeySchema).toEqual([
      { AttributeName: 'id', KeyType: 'HASH' },
    ]);
    expect(indexNames(UsersTable).sort()).toEqual([
      'byAgentCode',
      'byGroup',
      'byRoleStatus',
    ]);
  });

  it('keys Users.byGroup on group with status, role and name as the sort key', () => {
    const byGroup = UsersTable.Properties.GlobalSecondaryIndexes!.find(
      (i) => i.IndexName === 'byGroup',
    );

    expect(byGroup?.KeySchema.map((k) => `${k.AttributeName}:${k.KeyType}`)).toEqual([
      'group_id:HASH',
      'status:RANGE',
      'role:RANGE',
      'name:RANGE',
    ]);
  });

  it('keys AgentCodes on the code with byUser and byUsed indexes', () => {
    expect(AgentCodesTable.Properties.KeySchema).toEqual([
      { AttributeName: 'agent_code', KeyType: 'HASH' },
    ]);
    expect(indexNames(AgentCodesTable).sort()).toEqual(['byUsed', 'byUser']);
  });

  it('keys GroupTrainers on group and trainer with a byTrainer index', () => {
    expect(GroupTrainersTable.Properties.KeySchema).toEqual([
      { AttributeName: 'group_id', KeyType: 'HASH' },
      { AttributeName: 'trainer_id', KeyType: 'RANGE' },
    ]);
    expect(indexNames(GroupTrainersTable)).toEqual(['byTrainer']);
  });

  it('declares PointTransactions.bySubject with a two-attribute partition and sort key', () => {
    const bySubject = Resources.PointTransactionsTable.Properties.GlobalSecondaryIndexes!.find(
      (i) => i.IndexName === 'bySubject',
    );

    expect(bySubject?.KeySchema).toEqual([
      { AttributeName: 'subject_type', KeyType: 'HASH' },
      { AttributeName: 'subject_id', KeyType: 'HASH' },
      { AttributeName: 'activity', KeyType: 'RANGE' },
      { AttributeName: 'user_id', KeyType: 'RANGE' },
    ]);
  });
});

describe('serverless.yml backups and alarms', () => {
  const ofType = (type: string) =>
    Object.entries(Resources).filter(([, r]) => r.Type === type);
  const alarms = ofType('AWS::CloudWatch::Alarm').map(([, r]) => r.Properties);
  const events = Object.entries(config.functions).flatMap(([name, f]) =>
    (f.events ?? []).map((event) => ({ name, ...event })),
  );
  const arnOf = (value: unknown) =>
    (value as { 'Fn::GetAtt': [string, string] })['Fn::GetAtt'][0];

  it('can restore every table to an earlier moment', () => {
    for (const table of tables) {
      expect(table.Properties, table.Properties.TableName).toHaveProperty(
        'PointInTimeRecoverySpecification',
        { PointInTimeRecoveryEnabled: true },
      );
    }
  });

  it('emails an address that is kept in SSM, because this repository is public', () => {
    const address = "${ssm:/vistaq/${sls:stage}/alarm-email, ''}";

    expect(ofType('AWS::SNS::Subscription')).toEqual([
      [
        'AlarmEmail',
        {
          Type: 'AWS::SNS::Subscription',
          Condition: 'HasAlarmEmail',
          Properties: { TopicArn: { Ref: 'AlarmTopic' }, Protocol: 'email', Endpoint: address },
        },
      ],
    ]);
    expect(config.resources.Conditions.HasAlarmEmail).toEqual({
      'Fn::Not': [{ 'Fn::Equals': [address, ''] }],
    });
  });

  it('sends every alarm to that address after one failure, and none while nothing is reported', () => {
    expect(alarms).not.toHaveLength(0);
    for (const alarm of alarms) {
      expect(alarm).toMatchObject({
        AlarmName: expect.stringMatching(/^\$\{self:service\}-\$\{sls:stage\}-/),
        AlarmActions: [{ Ref: 'AlarmTopic' }],
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 1,
        EvaluationPeriods: 1,
        TreatMissingData: 'notBreaching',
      });
    }
  });

  it('has an alarm for the API answering with a server error', () => {
    expect(alarms).toContainEqual(
      expect.objectContaining({
        Namespace: 'AWS/ApiGateway',
        MetricName: '5xx',
        Dimensions: [{ Name: 'ApiId', Value: { Ref: 'HttpApi' } }],
        Statistic: 'Sum',
      }),
    );
  });

  it('counts the error log lines of every function that a stream or queue calls', () => {
    const called = events.filter((e) => e.stream || e.sqs).map((e) => e.name);
    const filters = ofType('AWS::Logs::MetricFilter').map(([, r]) => r.Properties);
    const metric = { MetricNamespace: '${self:service}-${sls:stage}', MetricName: 'PointsAndFiguresErrors' };

    expect(filters.map((f) => f.LogGroupName.Ref).sort()).toEqual(
      [...new Set(called)].map((n) => `${n[0].toUpperCase()}${n.slice(1)}LogGroup`).sort(),
    );
    for (const filter of filters) {
      expect(filter.FilterPattern).toBe('{ $.level = "error" }');
      expect(filter.MetricTransformations).toEqual([{ ...metric, MetricValue: '1', DefaultValue: 0 }]);
    }
    expect(alarms).toContainEqual(
      expect.objectContaining({ Namespace: metric.MetricNamespace, MetricName: metric.MetricName, Statistic: 'Sum' }),
    );
  });

  it('has an alarm for every queue that keeps what failed after all retries', () => {
    const fromStreams = events
      .filter((e) => e.stream)
      .map((e) => arnOf((e.stream!.destinations!.onFailure as { arn: unknown }).arn));
    const fromQueues = ofType('AWS::SQS::Queue')
      .filter(([, q]) => q.Properties.RedrivePolicy)
      .map(([, q]) => arnOf(q.Properties.RedrivePolicy.deadLetterTargetArn));
    const watched = alarms
      .filter((a) => a.Namespace === 'AWS/SQS')
      .map((a) => {
        expect(a.MetricName).toBe('ApproximateNumberOfMessagesVisible');
        return arnOf(a.Dimensions[0].Value);
      });

    expect(watched.sort()).toEqual([...new Set([...fromStreams, ...fromQueues])].sort());
  });
});

describe('serverless.yml Cognito resources', () => {
  const { UserPool, UserPoolClient } = Resources;

  it('offers email one-time codes on a paid-feature tier, with the PASSWORD factor Cognito requires', () => {
    expect(UserPool.Properties.UserPoolTier).toBe('ESSENTIALS');
    expect(UserPool.Properties.Policies).toEqual({
      SignInPolicy: { AllowedFirstAuthFactors: ['PASSWORD', 'EMAIL_OTP'] },
    });
  });

  it('sends sign-in email through the Sydney SES identity only on a stage with a sender', () => {
    expect(config.resources.Conditions.UseSes).toEqual({
      'Fn::Not': [{ 'Fn::Equals': ["${param:emailFrom, ''}", ''] }],
    });
    expect(UserPool.Properties.EmailConfiguration).toEqual({
      'Fn::If': [
        'UseSes',
        {
          EmailSendingAccount: 'DEVELOPER',
          From: "${param:emailFrom, ''}",
          SourceArn:
            'arn:aws:ses:ap-southeast-2:${aws:accountId}:identity/vistaq.co',
        },
        { EmailSendingAccount: 'COGNITO_DEFAULT' },
      ],
    });
    expect(config.params.staging.emailFrom).toBe('VistaQ <no-reply@vistaq.co>');
    expect(config.params.dev.emailFrom).toBeUndefined();
  });

  it('gives the sign-in email the code once, within the length Cognito accepts', () => {
    const email: string = UserPool.Properties.EmailAuthenticationMessage;

    expect(email.split('{####}')).toHaveLength(2);
    expect(email.length).toBeLessThan(20_000);
  });

  it('allows email MFA where SES sends, because Cognito ignores the sign-in email without it', () => {
    expect(UserPool.Properties.MfaConfiguration).toEqual({
      'Fn::If': ['UseSes', 'OPTIONAL', 'OFF'],
    });
    expect(UserPool.Properties.EnabledMfas).toEqual({
      'Fn::If': ['UseSes', ['EMAIL_OTP'], { Ref: 'AWS::NoValue' }],
    });
  });

  it('disables self sign-up so only the backend creates users', () => {
    expect(UserPool.Properties.AdminCreateUserConfig).toEqual({
      AllowAdminCreateUserOnly: true,
    });
  });

  it('enables only the USER_AUTH and refresh flows and hides unknown users', () => {
    expect(UserPoolClient.Properties.ExplicitAuthFlows).toEqual([
      'ALLOW_USER_AUTH',
      'ALLOW_REFRESH_TOKEN_AUTH',
    ]);
    expect(UserPoolClient.Properties.PreventUserExistenceErrors).toBe(
      'ENABLED',
    );
    expect(UserPoolClient.Properties.GenerateSecret).toBe(false);
  });

  it('gives a user 15 minutes to enter the emailed code', () => {
    expect(UserPoolClient.Properties.AuthSessionValidity).toBe(15);
  });

  it('keeps a sign-in for 12 hours, because the API has no refresh route', () => {
    expect(UserPoolClient.Properties.AccessTokenValidity).toBe(12);
    expect(UserPoolClient.Properties.TokenValidityUnits.AccessToken).toBe('hours');
  });
});
