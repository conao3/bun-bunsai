import { afterEach, expect, setSystemTime, test } from "bun:test";
import { startApp } from "./harness.ts";
import {
  AddTagsToOnPremisesInstancesCommand,
  BatchGetApplicationsCommand,
  BatchGetApplicationRevisionsCommand,
  BatchGetDeploymentGroupsCommand,
  BatchGetDeploymentsCommand,
  BatchGetOnPremisesInstancesCommand,
  CodeDeployClient,
  CreateApplicationCommand,
  CreateDeploymentCommand,
  CreateDeploymentConfigCommand,
  CreateDeploymentGroupCommand,
  DeleteApplicationCommand,
  DeleteDeploymentConfigCommand,
  DeleteDeploymentGroupCommand,
  DeregisterOnPremisesInstanceCommand,
  GetApplicationCommand,
  GetApplicationRevisionCommand,
  GetDeploymentCommand,
  GetDeploymentConfigCommand,
  GetDeploymentGroupCommand,
  GetOnPremisesInstanceCommand,
  ListApplicationRevisionsCommand,
  ListApplicationsCommand,
  ListDeploymentConfigsCommand,
  ListDeploymentGroupsCommand,
  ListDeploymentsCommand,
  ListOnPremisesInstancesCommand,
  ListTagsForResourceCommand,
  RegisterApplicationRevisionCommand,
  RegisterOnPremisesInstanceCommand,
  RemoveTagsFromOnPremisesInstancesCommand,
  StopDeploymentCommand,
  TagResourceCommand,
  UntagResourceCommand,
  UpdateApplicationCommand,
  UpdateDeploymentGroupCommand,
} from "@aws-sdk/client-codedeploy";

const sampleRevision = {
  revisionType: "S3" as const,
  s3Location: {
    bucket: "my-bucket",
    key: "myapp.zip",
    bundleType: "zip" as const,
  },
};

afterEach(() => setSystemTime());

const { endpoint, requestHandler } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;

const codedeploy = () =>
  new CodeDeployClient({ endpoint, region, credentials, requestHandler });

test("CodeDeploy application lifecycle", async () => {
  const client = codedeploy();
  const appName = "bunsai-e2e-app";

  const created = await client.send(
    new CreateApplicationCommand({
      applicationName: appName,
      computePlatform: "Server",
    }),
  );
  expect(created.applicationId).toBeDefined();

  const got = await client.send(
    new GetApplicationCommand({ applicationName: appName }),
  );
  expect(got.application?.applicationName).toBe(appName);
  expect(got.application?.computePlatform).toBe("Server");

  const listed = await client.send(new ListApplicationsCommand({}));
  expect(listed.applications).toContain(appName);

  await client.send(
    new TagResourceCommand({
      ResourceArn: `arn:aws:codedeploy:${region}:000000000000:application:${appName}`,
      Tags: [{ Key: "env", Value: "test" }],
    }),
  );
  const tags = await client.send(
    new ListTagsForResourceCommand({
      ResourceArn: `arn:aws:codedeploy:${region}:000000000000:application:${appName}`,
    }),
  );
  expect(tags.Tags).toEqual(
    expect.arrayContaining([{ Key: "env", Value: "test" }]),
  );

  await client.send(
    new UntagResourceCommand({
      ResourceArn: `arn:aws:codedeploy:${region}:000000000000:application:${appName}`,
      TagKeys: ["env"],
    }),
  );
  const tagsAfter = await client.send(
    new ListTagsForResourceCommand({
      ResourceArn: `arn:aws:codedeploy:${region}:000000000000:application:${appName}`,
    }),
  );
  expect(tagsAfter.Tags?.find((t) => t.Key === "env")).toBeUndefined();

  await client.send(
    new UpdateApplicationCommand({
      applicationName: appName,
      newApplicationName: `${appName}-renamed`,
    }),
  );
  const gotRenamed = await client.send(
    new GetApplicationCommand({ applicationName: `${appName}-renamed` }),
  );
  expect(gotRenamed.application?.applicationName).toBe(`${appName}-renamed`);

  await client.send(
    new DeleteApplicationCommand({ applicationName: `${appName}-renamed` }),
  );
  const listedAfterDelete = await client.send(new ListApplicationsCommand({}));
  expect(listedAfterDelete.applications).not.toContain(`${appName}-renamed`);
});

test("CodeDeploy deployment group lifecycle", async () => {
  const client = codedeploy();
  const appName = "bunsai-e2e-app-dg";
  const groupName = "bunsai-e2e-group";
  const roleArn = "arn:aws:iam::000000000000:role/CodeDeployRole";

  await client.send(new CreateApplicationCommand({ applicationName: appName }));

  const created = await client.send(
    new CreateDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
      serviceRoleArn: roleArn,
      deploymentConfigName: "CodeDeployDefault.AllAtOnce",
    }),
  );
  expect(created.deploymentGroupId).toBeDefined();

  const got = await client.send(
    new GetDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
    }),
  );
  expect(got.deploymentGroupInfo?.deploymentGroupName).toBe(groupName);
  expect(got.deploymentGroupInfo?.serviceRoleArn).toBe(roleArn);

  const listed = await client.send(
    new ListDeploymentGroupsCommand({ applicationName: appName }),
  );
  expect(listed.deploymentGroups).toContain(groupName);

  await client.send(
    new UpdateDeploymentGroupCommand({
      applicationName: appName,
      currentDeploymentGroupName: groupName,
      deploymentConfigName: "CodeDeployDefault.HalfAtATime",
    }),
  );
  const gotUpdated = await client.send(
    new GetDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
    }),
  );
  expect(gotUpdated.deploymentGroupInfo?.deploymentConfigName).toBe(
    "CodeDeployDefault.HalfAtATime",
  );

  const batch = await client.send(
    new BatchGetDeploymentGroupsCommand({
      applicationName: appName,
      deploymentGroupNames: [groupName],
    }),
  );
  expect(batch.deploymentGroupsInfo).toHaveLength(1);
  expect(batch.deploymentGroupsInfo?.[0]?.deploymentGroupName).toBe(groupName);

  await client.send(
    new DeleteDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
    }),
  );
  const listedAfterDelete = await client.send(
    new ListDeploymentGroupsCommand({ applicationName: appName }),
  );
  expect(listedAfterDelete.deploymentGroups).not.toContain(groupName);

  await client.send(new DeleteApplicationCommand({ applicationName: appName }));
});

test("CodeDeploy deployment lifecycle and stop guard", async () => {
  setSystemTime(Date.now());
  const client = codedeploy();
  const appName = "bunsai-e2e-app-dep";
  const groupName = "bunsai-e2e-group-dep";
  const roleArn = "arn:aws:iam::000000000000:role/CodeDeployRole";

  await client.send(new CreateApplicationCommand({ applicationName: appName }));
  await client.send(
    new CreateDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
      serviceRoleArn: roleArn,
    }),
  );

  const dep = await client.send(
    new CreateDeploymentCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
      description: "e2e test deployment",
      revision: sampleRevision,
    }),
  );
  expect(dep.deploymentId).toMatch(/^d-/);
  const deploymentId = dep.deploymentId!;

  const gotCreated = await client.send(
    new GetDeploymentCommand({ deploymentId }),
  );
  expect(gotCreated.deploymentInfo?.status).toBe("Created");

  setSystemTime(Date.now() + 1500);
  const gotInProgress = await client.send(
    new GetDeploymentCommand({ deploymentId }),
  );
  expect(gotInProgress.deploymentInfo?.status).toBe("InProgress");

  const stopResult = await client.send(
    new StopDeploymentCommand({ deploymentId }),
  );
  expect(stopResult.status).toBe("Succeeded");

  const gotStopped = await client.send(
    new GetDeploymentCommand({ deploymentId }),
  );
  expect(gotStopped.deploymentInfo?.status).toBe("Stopped");

  await expect(
    client.send(new StopDeploymentCommand({ deploymentId })),
  ).rejects.toThrow();

  const dep2 = await client.send(
    new CreateDeploymentCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
      revision: sampleRevision,
    }),
  );
  const deploymentId2 = dep2.deploymentId!;

  setSystemTime(Date.now() + 6000);
  const gotSucceeded = await client.send(
    new GetDeploymentCommand({ deploymentId: deploymentId2 }),
  );
  expect(gotSucceeded.deploymentInfo?.status).toBe("Succeeded");

  await expect(
    client.send(new StopDeploymentCommand({ deploymentId: deploymentId2 })),
  ).rejects.toThrow();

  const listed = await client.send(
    new ListDeploymentsCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
    }),
  );
  expect(listed.deployments).toContain(deploymentId);
  expect(listed.deployments).toContain(deploymentId2);

  const batch = await client.send(
    new BatchGetDeploymentsCommand({
      deploymentIds: [deploymentId, deploymentId2],
    }),
  );
  expect(batch.deploymentsInfo).toHaveLength(2);

  await client.send(
    new DeleteDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
    }),
  );
  await client.send(new DeleteApplicationCommand({ applicationName: appName }));
}, 30000);

test("CodeDeploy deployment config", async () => {
  const client = codedeploy();
  const configName = "bunsai-e2e-config";

  const listed = await client.send(new ListDeploymentConfigsCommand({}));
  expect(listed.deploymentConfigsList).toContain("CodeDeployDefault.AllAtOnce");
  expect(listed.deploymentConfigsList).toContain(
    "CodeDeployDefault.OneAtATime",
  );
  expect(listed.deploymentConfigsList).toContain(
    "CodeDeployDefault.HalfAtATime",
  );

  const got = await client.send(
    new GetDeploymentConfigCommand({
      deploymentConfigName: "CodeDeployDefault.AllAtOnce",
    }),
  );
  expect(got.deploymentConfigInfo?.deploymentConfigName).toBe(
    "CodeDeployDefault.AllAtOnce",
  );

  const created = await client.send(
    new CreateDeploymentConfigCommand({
      deploymentConfigName: configName,
      minimumHealthyHosts: { type: "HOST_COUNT", value: 1 },
      computePlatform: "Server",
    }),
  );
  expect(created.deploymentConfigId).toBeDefined();

  const gotCustom = await client.send(
    new GetDeploymentConfigCommand({ deploymentConfigName: configName }),
  );
  expect(gotCustom.deploymentConfigInfo?.deploymentConfigName).toBe(configName);

  await client.send(
    new DeleteDeploymentConfigCommand({ deploymentConfigName: configName }),
  );

  const listedAfter = await client.send(new ListDeploymentConfigsCommand({}));
  expect(listedAfter.deploymentConfigsList).not.toContain(configName);
});

test("CodeDeploy batch get applications", async () => {
  const client = codedeploy();
  const apps = ["bunsai-e2e-batch-1", "bunsai-e2e-batch-2"];

  for (const name of apps) {
    await client.send(new CreateApplicationCommand({ applicationName: name }));
  }

  const batch = await client.send(
    new BatchGetApplicationsCommand({ applicationNames: apps }),
  );
  expect(batch.applicationsInfo).toHaveLength(2);
  const names = batch.applicationsInfo!.map((a) => a.applicationName);
  expect(names).toContain("bunsai-e2e-batch-1");
  expect(names).toContain("bunsai-e2e-batch-2");

  for (const name of apps) {
    await client.send(new DeleteApplicationCommand({ applicationName: name }));
  }
});

test("CD-01: on-premises instance lifecycle", async () => {
  const client = codedeploy();
  const instanceName = "bunsai-e2e-onprem-1";
  const iamUserArn = "arn:aws:iam::000000000000:user/codedeploy-agent";

  await client.send(
    new RegisterOnPremisesInstanceCommand({
      instanceName,
      iamUserArn,
    }),
  );

  await expect(
    client.send(
      new RegisterOnPremisesInstanceCommand({ instanceName, iamUserArn }),
    ),
  ).rejects.toThrow();

  const got = await client.send(
    new GetOnPremisesInstanceCommand({ instanceName }),
  );
  expect(got.instanceInfo?.instanceName).toBe(instanceName);
  expect(got.instanceInfo?.iamUserArn).toBe(iamUserArn);
  expect(got.instanceInfo?.deregisterTime).toBeUndefined();

  await client.send(
    new AddTagsToOnPremisesInstancesCommand({
      instanceNames: [instanceName],
      tags: [{ Key: "env", Value: "test" }],
    }),
  );
  const gotTagged = await client.send(
    new GetOnPremisesInstanceCommand({ instanceName }),
  );
  expect(gotTagged.instanceInfo?.tags).toEqual(
    expect.arrayContaining([{ Key: "env", Value: "test" }]),
  );

  const listed = await client.send(
    new ListOnPremisesInstancesCommand({
      registrationStatus: "Registered",
    }),
  );
  expect(listed.instanceNames).toContain(instanceName);

  const listedByTag = await client.send(
    new ListOnPremisesInstancesCommand({
      tagFilters: [{ Key: "env", Value: "test" }],
    }),
  );
  expect(listedByTag.instanceNames).toContain(instanceName);

  const batch = await client.send(
    new BatchGetOnPremisesInstancesCommand({ instanceNames: [instanceName] }),
  );
  expect(batch.instanceInfos).toHaveLength(1);
  expect(batch.instanceInfos?.[0]?.instanceName).toBe(instanceName);

  await client.send(
    new RemoveTagsFromOnPremisesInstancesCommand({
      instanceNames: [instanceName],
      tags: [{ Key: "env" }],
    }),
  );

  await client.send(new DeregisterOnPremisesInstanceCommand({ instanceName }));

  const gotDeregistered = await client.send(
    new GetOnPremisesInstanceCommand({ instanceName }),
  );
  expect(gotDeregistered.instanceInfo?.deregisterTime).toBeDefined();

  const listedDeregistered = await client.send(
    new ListOnPremisesInstancesCommand({
      registrationStatus: "Deregistered",
    }),
  );
  expect(listedDeregistered.instanceNames).toContain(instanceName);

  await expect(
    client.send(new GetOnPremisesInstanceCommand({ instanceName: "no-such" })),
  ).rejects.toThrow();
});

test("CD-02: application revision registry", async () => {
  const client = codedeploy();
  const appName = "bunsai-e2e-revision-app";
  const rev = {
    revisionType: "S3" as const,
    s3Location: {
      bucket: "rev-bucket",
      key: "app-v1.zip",
      bundleType: "zip" as const,
    },
  };

  await client.send(new CreateApplicationCommand({ applicationName: appName }));

  await expect(
    client.send(
      new GetApplicationRevisionCommand({
        applicationName: appName,
        revision: rev,
      }),
    ),
  ).rejects.toThrow();

  await client.send(
    new RegisterApplicationRevisionCommand({
      applicationName: appName,
      revision: rev,
      description: "version 1",
    }),
  );

  const got = await client.send(
    new GetApplicationRevisionCommand({
      applicationName: appName,
      revision: rev,
    }),
  );
  expect(got.applicationName).toBe(appName);
  expect(got.revisionInfo?.description).toBe("version 1");

  const listed = await client.send(
    new ListApplicationRevisionsCommand({ applicationName: appName }),
  );
  expect(listed.revisions).toHaveLength(1);

  const batchRevs = await client.send(
    new BatchGetApplicationRevisionsCommand({
      applicationName: appName,
      revisions: [rev],
    }),
  );
  expect(batchRevs.revisions).toHaveLength(1);

  await client.send(new DeleteApplicationCommand({ applicationName: appName }));
});

test("CD-03: DeleteDeploymentConfig in-use guard", async () => {
  const client = codedeploy();
  const appName = "bunsai-e2e-depconfig-app";
  const groupName = "bunsai-e2e-depconfig-group";
  const configName = "bunsai-e2e-inuse-config";
  const roleArn = "arn:aws:iam::000000000000:role/CodeDeployRole";

  await client.send(new CreateApplicationCommand({ applicationName: appName }));
  await client.send(
    new CreateDeploymentConfigCommand({
      deploymentConfigName: configName,
      minimumHealthyHosts: { type: "HOST_COUNT", value: 0 },
      computePlatform: "Server",
    }),
  );
  await client.send(
    new CreateDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
      serviceRoleArn: roleArn,
      deploymentConfigName: configName,
    }),
  );

  await expect(
    client.send(
      new DeleteDeploymentConfigCommand({ deploymentConfigName: configName }),
    ),
  ).rejects.toThrow();

  await expect(
    client.send(
      new DeleteDeploymentConfigCommand({
        deploymentConfigName: "CodeDeployDefault.AllAtOnce",
      }),
    ),
  ).rejects.toThrow();

  await client.send(
    new DeleteDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: groupName,
    }),
  );
  await client.send(
    new DeleteDeploymentConfigCommand({ deploymentConfigName: configName }),
  );
  await client.send(new DeleteApplicationCommand({ applicationName: appName }));
});

test("CD-04: deploymentConfigName existence validation", async () => {
  const client = codedeploy();
  const appName = "bunsai-e2e-depconfig-exists-app";
  const roleArn = "arn:aws:iam::000000000000:role/CodeDeployRole";

  await client.send(new CreateApplicationCommand({ applicationName: appName }));

  await expect(
    client.send(
      new CreateDeploymentGroupCommand({
        applicationName: appName,
        deploymentGroupName: "grp",
        serviceRoleArn: roleArn,
        deploymentConfigName: "NonExistentConfig",
      }),
    ),
  ).rejects.toThrow();

  await client.send(
    new CreateDeploymentGroupCommand({
      applicationName: appName,
      deploymentGroupName: "grp",
      serviceRoleArn: roleArn,
    }),
  );

  await expect(
    client.send(
      new UpdateDeploymentGroupCommand({
        applicationName: appName,
        currentDeploymentGroupName: "grp",
        deploymentConfigName: "NonExistentConfig",
      }),
    ),
  ).rejects.toThrow();

  await expect(
    client.send(
      new CreateDeploymentCommand({
        applicationName: appName,
        deploymentGroupName: "grp",
        deploymentConfigName: "NonExistentConfig",
        revision: sampleRevision,
      }),
    ),
  ).rejects.toThrow();

  await expect(
    client.send(
      new CreateDeploymentCommand({
        applicationName: appName,
        deploymentGroupName: "grp",
      }),
    ),
  ).rejects.toThrow();

  await client.send(new DeleteApplicationCommand({ applicationName: appName }));
});
