# Infrastructure outside the stage stacks

What `serverless.yml` cannot create for itself: the SES identity every stage shares, and the role each stage deploys with.

## SES sending identity for Cognito email

The user pools live in ap-southeast-5 (Malaysia). For a pool in that region, Cognito sends through its own SES configuration (`DEVELOPER`) only with an identity in **ap-southeast-2 (Sydney)**, the first SES region its docs list for Malaysia. An identity in ap-southeast-5 is not accepted.

1. Create the `vistaq.co` domain identity with Easy DKIM:

   ```bash
   aws cloudformation deploy --region ap-southeast-2 \
     --stack-name vistaq-email --template-file infra/email-identity.yml
   ```

   The stack outputs `DkimRecord1` to `DkimRecord3`. Add each as a CNAME in the vistaq.co DNS on Vercel. The identity is verified once SES sees them.

2. Let Cognito in ap-southeast-5 send through it. CloudFormation has no resource for an SES sending authorization policy, so this step is a CLI call:

   ```bash
   aws sesv2 create-email-identity-policy --region ap-southeast-2 \
     --email-identity vistaq.co --policy-name cognito-ap-southeast-5 \
     --policy file://infra/ses-cognito-policy.json
   ```

   The policy trusts `cognito-idp.ap-southeast-5.amazonaws.com`, and only for this account's user pools in that region. To change it later, use `update-email-identity-policy` with the same name.

3. Check the identity and its policy:

   ```bash
   aws sesv2 get-email-identity --region ap-southeast-2 --email-identity vistaq.co \
     --query "{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status}"
   aws sesv2 get-email-identity-policies --region ap-southeast-2 --email-identity vistaq.co
   ```

4. Production access. SES starts every region in the sandbox, where it delivers only to verified addresses. Leaving the sandbox in ap-southeast-2 needs an AWS review, requested with `aws sesv2 put-account-details --production-access-enabled`. Until it is granted, keep every stage on Cognito's default email.

The stack keeps the identity if it is deleted (`DeletionPolicy: Retain`), because every stage's sign-in email depends on it.

## Deploy role for a stage

`deploy-role.yml` creates two things for one stage:

- **`vistaq-deploy-<stage>`**, the role the stage's GitHub workflow deploys with. Only this repository's `<stage>` GitHub environment can assume it. It can change that stage's own resources. It cannot read table data, report files or users, and it cannot delete the stack, a table, the reports bucket or the user pool. It can still deploy code, and that code can read the stage's data.
- **`vistaq-<stage>-lambda-boundary`**, a cap on what the stage's functions can ever be allowed to do. The deploy role can only write a function role that has it, so it cannot give the functions admin rights and work through them.

Staging and production each have their own stack, `vistaq-deploy-staging` and `vistaq-deploy-production`. Create a stage's stack before its first deploy, with your own credentials:

```bash
aws cloudformation deploy --region ap-southeast-5 \
  --stack-name vistaq-deploy-production --template-file infra/deploy-role.yml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides Stage=production TablePrefix=prod_vistaq_ ApiDomainName=api.vistaq.co
```

Then name the boundary in the stage's `lambdaBoundary` param in `serverless.yml`. A stage without that param has no boundary.

Staging's stack has `Stage=staging TablePrefix=stg_vistaq_ 'ApiDomainName=stg-api*.vistaq.co'` and its `HttpApiId`. The `*` covers both `stg-apiv2` and `stg-api`, the name staging moves back to.

A stage that already runs needs the boundary on its function role before the limited role can deploy it, because the role may only write to a function role that has it:

```bash
aws iam put-role-permissions-boundary \
  --role-name vistaq-<stage>-ap-southeast-5-lambdaRole \
  --permissions-boundary arn:aws:iam::<account id>:policy/vistaq-<stage>-lambda-boundary
```

An HTTP API's id is random and only known after the first deploy. Until it is set, the role can also change the other HTTP APIs in the region. Close that gap right after the first deploy; the other parameters keep their values:

```bash
aws cloudformation deploy --region ap-southeast-5 \
  --stack-name vistaq-deploy-production --template-file infra/deploy-role.yml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides HttpApiId=<HttpApiId stack output>
```

When `serverless.yml` changes, this template may have to change first, and be deployed before the stage:

- a new permission for the functions goes in the boundary too (a unit test fails until it does);
- a new kind of resource, or a new setting on one, may need a new action in the deploy policy.

### Rehearse it on a throwaway stage

A missing permission would make a stage's first deploy roll back and leave its retained tables behind. So try the template on a stage that keeps nothing:

1. Create the role for a stage called `rehearsal`, and let yourself assume it:

   ```bash
   aws cloudformation deploy --region ap-southeast-5 \
     --stack-name vistaq-deploy-rehearsal --template-file infra/deploy-role.yml \
     --capabilities CAPABILITY_NAMED_IAM \
     --parameter-overrides Stage=rehearsal TablePrefix=rehearsal_vistaq_ \
       ApiDomainName=stg-api.vistaq.co TestPrincipalArn=<your IAM ARN>
   ```

2. Add a `rehearsal` block to `params` in `serverless.yml`, and do not commit it. Copy `dev`, then add `lambdaBoundary: vistaq-rehearsal-lambda-boundary`, `apiDomainName: stg-api.vistaq.co` and the spare `stg-api` certificate. DNS does not change, so the old staging API keeps answering on that name.
3. Deploy the stage with the role's credentials, then add `emailFrom` and deploy again.
4. Check that the functions work inside the boundary: `TABLE_PREFIX=rehearsal_vistaq_ npm run seed:reference`, then `npm run seed:api -- --stage rehearsal`. Points and statistics should follow, and the failure queues should stay empty. Also start and submit a report upload, and change, disable and delete a user.
5. With your own credentials, run `npx sls remove --stage rehearsal`, delete the `vistaq-deploy-rehearsal` stack and remove the params block.

If the first deploy fails, the error names the missing permission. Add it, then delete the failed `vistaq-rehearsal` stack with your own credentials before trying again: the role may not delete tables, the bucket or the user pool, so they are left behind.
