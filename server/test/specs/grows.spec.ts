import { anonymous, createAccount, Session, unique } from '../support/api';
import { claimCodeOf, registerDevice } from '../support/device';
import { rowsIn, shareLinkOnGrow } from '../support/fixtures';
import { A_PICTURE } from '../support/pictures';

/**
 * A grow over HTTP: the new-grow sheet, the phase it enters, and the move that
 * sends half of it to the fridge.
 *
 * The unit suite has the arithmetic and the access matrix against a database;
 * what is checked here is the rest of the way - that the bodies the contract
 * describes are the bodies the routes take, that the derived facts ride on the
 * answers rather than being left to a client, and that a stranger is told the
 * grow is not there.
 */

let owner: Session;
let stranger: Session;
let tent: string;

/** A tent with a controller in it, which is what a claim leaves behind. */
const tentWithAController = async (): Promise<string> => {
  const device = await registerDevice('controller');
  const claimed = await owner.client
    .post('/v1/devices/claims')
    .send({ code: await claimCodeOf(device.deviceId) })
    .expect(201);

  return claimed.body.device.spaceId as string;
};

const startAGrow = async (over: Record<string, unknown> = {}) => {
  const created = await owner.client
    .post('/v1/grows')
    .send({
      name: 'Spring run',
      type: 'photoperiod',
      plants: [
        { strain: 'Amnesia', count: 2 },
        { strain: 'Gelato', count: 1 },
      ],
      spaceId: tent,
      ...over,
    })
    .expect(201);

  return created.body;
};

beforeAll(async () => {
  owner = await createAccount('grows-owner');
  stranger = await createAccount('grows-stranger');
  tent = await tentWithAController();
});

describe('the new-grow sheet', () => {
  it('makes a plant per plant and stands them where the sheet said', async () => {
    const grow = await startAGrow();

    expect(grow).toMatchObject({ ownerId: owner.userId, type: 'photoperiod', visibility: 'private' });
    expect(grow.slug).toEqual(expect.any(String));
    expect(grow.placements).toHaveLength(1);
    expect(grow.placements[0]).toMatchObject({ spaceId: tent, endedAt: null });

    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    expect(plants.body.items.map((plant: { label: string }) => plant.label)).toEqual(['Amnesia 1', 'Amnesia 2', 'Gelato 1']);
  });

  /** A grow started without a name stored the sheet's "Ohne Namen" as its plants' strain. */
  it('keeps no strain for plants nobody named one for, and numbers them under the grow´s name', async () => {
    const grow = await startAGrow({ name: 'Erster Grow', plants: [{ strain: '', count: 2 }] });

    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    expect(plants.body.items.map((plant: { label: string; strain: string }) => [plant.label, plant.strain])).toEqual([
      ['Erster Grow 1', ''],
      ['Erster Grow 2', ''],
    ]);
  });

  it('counts its days from its start before the grow has entered a phase, and names no stage', async () => {
    const grow = await startAGrow();

    expect(grow.summary).toMatchObject({ dayNumber: 1, stage: null, isAuto: false, groups: [] });
  });

  it('refuses a body the contract does not describe', async () => {
    const refused = await owner.client.post('/v1/grows').send({ name: 'No type at all', plants: [] }).expect(400);

    expect(refused.body.code).toBe('validation_failed');
    expect(refused.body.errors.map((issue: { field: string }) => issue.field)).toContain('type');
  });
});

describe('entering a phase', () => {
  it('starts the day counter and says who put the grow there', async () => {
    const grow = await startAGrow();

    const phase = await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'seedling' }).expect(201);
    expect(phase.body).toMatchObject({ stage: 'seedling', source: 'human', setBy: owner.userId });

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.summary).toMatchObject({ dayNumber: 1, weekNumber: 1, stage: 'seedling', phaseDay: 1, isAuto: false });
  });

  it('lists the groups once some of the plants have gone their own way', async () => {
    const grow = await startAGrow();
    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    const one = plants.body.items[0].id;

    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'vegetative' }).expect(201);
    await owner.client
      .post(`/v1/grows/${grow.id}/phases`)
      .send({ stage: 'drying', plantIds: [one] })
      .expect(201);

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.summary.stage).toBe('vegetative');
    expect(read.body.summary.groups.map((group: { stage: string }) => group.stage)).toEqual(['vegetative', 'drying']);
  });

  it('refuses a plant that is not in this grow', async () => {
    const grow = await startAGrow();
    const refused = await owner.client
      .post(`/v1/grows/${grow.id}/phases`)
      .send({ stage: 'drying', plantIds: ['not-a-plant'] })
      .expect(422);

    expect(refused.body.code).toBe('plants_not_in_grow');
  });
});

describe('moving plants', () => {
  it('leaves the ones that stayed where they were, and says where each of them is', async () => {
    const grow = await startAGrow();
    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    const moving = plants.body.items[0].id;

    await owner.client
      .post(`/v1/grows/${grow.id}/placements`)
      .send({ spaceId: null, plantIds: [moving] })
      .expect(201);

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.summary.locations).toEqual([
      { spaceId: tent, plantIds: plants.body.items.slice(1).map((plant: { id: string }) => plant.id) },
      { spaceId: null, plantIds: [moving] },
    ]);
  });
});

describe('correcting what was written down', () => {
  const plantsOf = async (growId: string): Promise<string[]> =>
    (await owner.client.get(`/v1/grows/${growId}/plants`).expect(200)).body.items.map((plant: { id: string }) => plant.id);

  const diaryOf = async (growId: string, kind: string) =>
    (await owner.client.get(`/v1/entries?growId=${growId}&kinds=${kind}`).expect(200)).body.items;

  it('moves a phase and the line that announced it to the day it really began', async () => {
    const grow = await startAGrow();
    const phase = await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'seedling' }).expect(201);

    const reallyBegan = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
    const corrected = await owner.client
      .patch(`/v1/grows/${grow.id}/phases/${phase.body.id}`)
      .send({ stage: 'vegetative', startedAt: reallyBegan })
      .expect(200);

    expect(corrected.body).toMatchObject({ stage: 'vegetative', startedAt: reallyBegan, source: 'human', setBy: owner.userId });
    expect((await owner.client.get(`/v1/grows/${grow.id}`).expect(200)).body.summary).toMatchObject({ dayNumber: 7, stage: 'vegetative' });

    const [line] = await diaryOf(grow.id, 'phase');
    expect(line).toMatchObject({ occurredAt: reallyBegan, values: { stage: 'vegetative' } });
  });

  it('takes a phase back together with the line that announced it', async () => {
    const grow = await startAGrow();
    const phase = await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'seedling' }).expect(201);

    await owner.client.delete(`/v1/grows/${grow.id}/phases/${phase.body.id}`).expect(204);

    expect((await owner.client.get(`/v1/grows/${grow.id}`).expect(200)).body.phases).toEqual([]);
    expect(await diaryOf(grow.id, 'phase')).toEqual([]);
    await owner.client.delete(`/v1/grows/${grow.id}/phases/${phase.body.id}`).expect(404);
  });

  it('closes a placement on the day the plants really left', async () => {
    const grow = await startAGrow();
    const moved = await owner.client
      .post(`/v1/grows/${grow.id}/placements`)
      .send({ spaceId: null, plantIds: [(await plantsOf(grow.id))[0]] })
      .expect(201);

    const left = new Date().toISOString();
    const closed = await owner.client.patch(`/v1/grows/${grow.id}/placements/${moved.body.id}`).send({ endedAt: left }).expect(200);

    expect(closed.body.endedAt).toBe(left);
  });

  it('refuses the only placement that says where the grow is', async () => {
    const grow = await startAGrow();
    const refused = await owner.client.delete(`/v1/grows/${grow.id}/placements/${grow.placements[0].id}`).expect(409);

    expect(refused.body.code).toBe('grow_stands_nowhere');
  });

  it('takes a move back together with its line', async () => {
    const grow = await startAGrow();
    // One plant, so that the rest of the grow keeps an open placement: a grow
    // always answers where it is, and the last one saying so is not removed.
    const moved = await owner.client
      .post(`/v1/grows/${grow.id}/placements`)
      .send({ spaceId: null, plantIds: [(await plantsOf(grow.id))[0]] })
      .expect(201);

    await owner.client.delete(`/v1/grows/${grow.id}/placements/${moved.body.id}`).expect(204);

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.placements.map((row: { id: string }) => row.id)).not.toContain(moved.body.id);
    expect(await diaryOf(grow.id, 'move')).toEqual([]);
    // The plant stands where it stood, with the rest of the grow, as one stay again.
    expect(read.body.placements).toMatchObject([{ id: grow.placements[0].id, endedAt: null, plantIds: null }]);
  });

  it('takes the newest stay of a whole grow back to the stay before it', async () => {
    const grow = await startAGrow();
    const moved = await owner.client.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: null }).expect(201);

    await owner.client.delete(`/v1/grows/${grow.id}/placements/${moved.body.id}`).expect(204);

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.placements).toMatchObject([{ id: grow.placements[0].id, spaceId: grow.placements[0].spaceId, endedAt: null }]);
  });
});

describe('harvesting', () => {
  it('cuts the whole grow down, weighs it and ends it', async () => {
    const grow = await startAGrow();
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering' }).expect(201);

    const harvestedAt = new Date().toISOString();
    const cut = await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ harvestedAt, wetWeightG: 900, dryWeightG: 210 }).expect(201);

    expect(cut.body.plants).toHaveLength(3);
    expect(cut.body.plants.every((plant: { status: string }) => plant.status === 'harvested')).toBe(true);
    expect(cut.body.entryId).toEqual(expect.any(String));

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.endedAt).toBe(harvestedAt);
  });

  it('leaves the grow running while some of its plants stay up', async () => {
    const grow = await startAGrow();
    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    const first = plants.body.items[0].id;

    const cut = await owner.client
      .post(`/v1/grows/${grow.id}/harvests`)
      .send({ plantIds: [first], wetWeightG: 300 })
      .expect(201);
    expect(cut.body.plants.map((plant: { id: string }) => plant.id)).toEqual([first]);

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.endedAt).toBeNull();

    const refused = await owner.client
      .post(`/v1/grows/${grow.id}/harvests`)
      .send({ plantIds: [first] })
      .expect(409);
    expect(refused.body.code).toBe('plants_already_harvested');
  });

  /** A plant deleted after a harvest takes its harvest line along; one of several keeps the others, as typed. */
  it('takes a deleted plant out of its harvest, and its own harvest out of the diary', async () => {
    const grow = await startAGrow();
    const plants: string[] = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body.items.map((plant: { id: string }) => plant.id);
    await owner.client
      .post(`/v1/grows/${grow.id}/harvests`)
      .send({ plantIds: [plants[0]], wetWeightG: 60 })
      .expect(201);
    await owner.client
      .post(`/v1/grows/${grow.id}/harvests`)
      .send({ plantIds: [plants[1], plants[2]], wetWeightG: 200, dryWeightG: 41 })
      .expect(201);

    await owner.client.delete(`/v1/plants/${plants[0]}`).expect(204);
    await owner.client.delete(`/v1/plants/${plants[1]}`).expect(204);

    const lines = (await owner.client.get(`/v1/entries?growId=${grow.id}&kinds=harvest`).expect(200)).body.items;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ plantIds: [plants[2]], values: { kind: 'harvest', wetWeightG: 200, dryWeightG: 41 } });
  });

  /**
   * The harvest that ends a grow is dated to the instant the grow ended, where its last day ends: read up to that
   * instant and not through it, the owner's diary and a link's left out the line that ended the grow.
   */
  it('ends the diary of the grow it ended, the owner´s and a link´s', async () => {
    const grow = await startAGrow();
    const cut = await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 45, dryWeightG: 9 }).expect(201);
    const token = unique('ended-by-harvest');
    await shareLinkOnGrow(grow.id, token);

    const linesOf = (page: { items: { days: { entries: { id: string }[] }[] }[] }) =>
      page.items.flatMap(week => week.days.flatMap(day => day.entries.map(line => line.id)));
    const own = (await owner.client.get(`/v1/grows/${grow.id}/diary`).expect(200)).body;
    const linked = (await anonymous().get(`/v1/grows/${grow.id}/diary`).set('X-Share-Token', token).expect(200)).body;

    expect(linesOf(own)).toContain(cut.body.entryId);
    expect(linesOf(linked)).toContain(cut.body.entryId);
  });

  /**
   * One yield everywhere, what was weighed: the amounts typed into the harvests' lines. A plant deleted from a harvest
   * of two kept the line as typed, while the report added up the plants' shares and dropped the deleted one's.
   */
  it('states what was typed in on every page, after a plant weighed with others is deleted', async () => {
    const grow = await startAGrow();
    const plants: string[] = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body.items.map((plant: { id: string }) => plant.id);
    await owner.client
      .post(`/v1/grows/${grow.id}/harvests`)
      .send({ plantIds: [plants[0], plants[1]], wetWeightG: 100, dryWeightG: 22 })
      .expect(201);
    await owner.client.delete(`/v1/plants/${plants[1]}`).expect(204);
    await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 45, dryWeightG: 9 }).expect(201);

    const report = (await owner.client.get(`/v1/grows/${grow.id}/report`).expect(200)).body;
    const card = (await owner.client.get('/v1/home/grows').expect(200)).body.items.find((one: { growId: string }) => one.growId === grow.id);

    expect(report.harvest).toMatchObject({ wetWeightG: 145, dryWeightG: 31 });
    expect(card.harvest).toMatchObject({ wetWeightG: 145, dryWeightG: 31 });
  });

  /**
   * The dry weight comes days later, and a typo is put right: on the harvest's line, which every page reads, its
   * plants taking their shares of it. Nothing in the app could add or correct a weight once the harvest was written.
   */
  it('takes a weight left empty days later, and a typo put right, on the harvest´s line', async () => {
    const grow = await startAGrow();
    const plants: string[] = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body.items.map((plant: { id: string }) => plant.id);
    const shared = await owner.client
      .post(`/v1/grows/${grow.id}/harvests`)
      .send({ plantIds: [plants[0], plants[1]], wetWeightG: 1000 })
      .expect(201);
    const last = await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 40 }).expect(201);

    await owner.client
      .patch(`/v1/entries/${shared.body.entryId}`)
      .send({ values: { kind: 'harvest', wetWeightG: 100, dryWeightG: 22 } })
      .expect(200);
    await owner.client
      .patch(`/v1/entries/${last.body.entryId}`)
      .send({ values: { kind: 'harvest', wetWeightG: 40, dryWeightG: 9 } })
      .expect(200);

    const report = (await owner.client.get(`/v1/grows/${grow.id}/report`).expect(200)).body;
    const lines = (await owner.client.get(`/v1/entries?growId=${grow.id}&kinds=harvest`).expect(200)).body.items;
    const weighed = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body.items.map(
      (plant: { harvest: { wetWeightG: number; dryWeightG: number } }) => [plant.harvest.wetWeightG, plant.harvest.dryWeightG],
    );
    expect(report.harvest).toMatchObject({ wetWeightG: 140, dryWeightG: 31 });
    expect(lines.map((line: { values: unknown }) => line.values)).toEqual(
      expect.arrayContaining([
        { kind: 'harvest', wetWeightG: 100, dryWeightG: 22 },
        { kind: 'harvest', wetWeightG: 40, dryWeightG: 9 },
      ]),
    );
    expect(weighed).toEqual([
      [50, 11],
      [50, 11],
      [40, 9],
    ]);

    // No harvest is written through the diary: its weights are a harvest's line's alone.
    const refused = await owner.client
      .post('/v1/entries')
      .send({ kind: 'harvest', growId: grow.id, values: { kind: 'harvest', wetWeightG: 1, dryWeightG: null } })
      .expect(400);
    expect(refused.body.code).toBe('validation_failed');
  });

  /**
   * The one thing a harvest leaves behind that a stranger could read. The page
   * is asserted against rather than for: a weight that reached it would be a
   * setting somebody turned on and the server ignored.
   */
  it('tells a stranger nothing about what it weighed', async () => {
    const shy = await createAccount('grows-shy');
    await shy.client
      .patch('/v1/me')
      .send({ privacy: { hideWeights: true, hideCounts: false } })
      .expect(200);

    const theirs = (
      await shy.client
        .post('/v1/grows')
        .send({ name: 'Quiet harvest', type: 'autoflower', plants: [{ strain: 'Gelato', count: 2 }] })
        .expect(201)
    ).body;
    await shy.client.post(`/v1/grows/${theirs.id}/phases`).send({ stage: 'flowering' }).expect(201);
    await shy.client.post(`/v1/grows/${theirs.id}/harvests`).send({ wetWeightG: 777, dryWeightG: 181 }).expect(201);
    await shy.client.patch(`/v1/grows/${theirs.id}`).send({ visibility: 'public' }).expect(200);

    const page = await anonymous().get(`/v1/public/grows/${theirs.slug}`).expect(200);
    expect(page.body.harvest).toMatchObject({ wetWeightG: null, dryWeightG: null });
    // As whole numbers rather than as substrings: the page is full of ids, and
    // three digits turn up inside a uuid often enough to fail on a Tuesday.
    expect(JSON.stringify(page.body)).not.toMatch(/\b777\b/);
    expect(JSON.stringify(page.body)).not.toMatch(/\b181\b/);
  });
});

describe('splitting a grow', () => {
  it('sends some of it to dry while the rest goes on flowering', async () => {
    const grow = await startAGrow();
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering' }).expect(201);

    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    const drying = plants.body.items[0].id;

    const split = await owner.client
      .post(`/v1/grows/${grow.id}/splits`)
      .send({ plantIds: [drying], stage: 'drying', spaceId: null })
      .expect(201);

    expect(split.body.phase).toMatchObject({ stage: 'drying', plantIds: [drying] });
    expect(split.body.placement).toMatchObject({ spaceId: null, plantIds: [drying] });

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.summary.stage).toBe('flowering');
    expect(read.body.summary.groups.map((group: { stage: string }) => group.stage)).toEqual(['flowering', 'drying']);
    expect(read.body.summary.locations).toEqual([
      { spaceId: tent, plantIds: plants.body.items.slice(1).map((plant: { id: string }) => plant.id) },
      { spaceId: null, plantIds: [drying] },
    ]);
  });

  /** The Bericht of a grow two of whose plants went into flowering said only "Veg": a split is a chapter of its own. */
  it('tells a phase only some of the plants entered as a chapter of the report, beside the grow´s own', async () => {
    const grow = await startAGrow();
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'vegetative' }).expect(201);
    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    const split = await owner.client
      .post(`/v1/grows/${grow.id}/splits`)
      .send({ plantIds: [plants.body.items[0].id], stage: 'flowering' })
      .expect(201);

    const report = (await owner.client.get(`/v1/grows/${grow.id}/report`).expect(200)).body;
    expect(report.phases.map((chapter: { stage: string; phaseId: string }) => [chapter.stage, chapter.phaseId === split.body.phase.id])).toEqual([
      ['flowering', true],
      ['vegetative', false],
    ]);
    expect(report.phases[0]).toMatchObject({ endedAt: null, dayTo: null, spaceIds: [tent] });
  });

  /** With the drying plant cut, the grow read "Trocknung" over the plant still flowering, and Eintrag offered Reifung next. */
  it('names the grow by the stage of the plants still standing once a split´s plants are harvested', async () => {
    const grow = await startAGrow();
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering' }).expect(201);
    const drying = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body.items
      .slice(0, 2)
      .map((plant: { id: string }) => plant.id);
    await owner.client.post(`/v1/grows/${grow.id}/splits`).send({ plantIds: drying, stage: 'drying' }).expect(201);
    await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ plantIds: drying, wetWeightG: 95 }).expect(201);

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.endedAt).toBeNull();
    expect(read.body.summary.stage).toBe('flowering');
    // Start's card counts the split by the plant still standing, so no "1 von 3 Pflanzen" is said of the one left.
    const card = (await owner.client.get(`/v1/spaces/${tent}/overview`).expect(200)).body.grows.find(
      (one: { growId: string }) => one.growId === grow.id,
    );
    expect(card).toMatchObject({ stage: 'flowering', plantCount: 3, standingCount: 1 });
    expect(card.stageGroups).toEqual(
      expect.arrayContaining([
        { stage: 'flowering', plantCount: 1 },
        { stage: 'drying', plantCount: 0 },
      ]),
    );
  });

  /** A split chapter counted the other plants' waterings and took the other plant's photo as its cover. */
  it('counts in a split´s chapter only the lines about its plants and the whole grow, and takes its cover from them', async () => {
    const grow = await startAGrow();
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering' }).expect(201);
    const [drying, flowering] = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body.items.map(
      (plant: { id: string }) => plant.id,
    );
    const split = await owner.client
      .post(`/v1/grows/${grow.id}/splits`)
      .send({ plantIds: [drying], stage: 'drying' })
      .expect(201);
    const write = (body: Record<string, unknown>) =>
      owner.client
        .post('/v1/entries')
        .send({ growId: grow.id, ...body })
        .expect(201);
    await write({ kind: 'water', plantIds: [flowering], values: { kind: 'water', litres: 0.3 } });
    await write({ kind: 'water', values: { kind: 'water', litres: 1 } });
    const picture = (
      await owner.client.post('/v1/media').field('kind', 'photo').field('growId', grow.id).attach('file', A_PICTURE, 'other.png').expect(201)
    ).body;
    await write({ kind: 'photo', plantIds: [flowering], mediaIds: [picture.id], values: { kind: 'photo' } });

    const report = (await owner.client.get(`/v1/grows/${grow.id}/report`).expect(200)).body;
    const chapter = report.phases.find((one: { phaseId: string }) => one.phaseId === split.body.phase.id);
    expect(chapter).toMatchObject({ waterCount: 1, coverMediaId: null });
  });

  it('refuses a split that gives the plants neither a phase nor a place', async () => {
    const grow = await startAGrow();
    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);

    const refused = await owner.client
      .post(`/v1/grows/${grow.id}/splits`)
      .send({ plantIds: [plants.body.items[0].id] })
      .expect(422);

    expect(refused.body.code).toBe('split_does_nothing');
  });

  it('refuses a split that names no plant at all', async () => {
    const grow = await startAGrow();
    const refused = await owner.client.post(`/v1/grows/${grow.id}/splits`).send({ plantIds: [], stage: 'drying' }).expect(400);

    expect(refused.body.code).toBe('validation_failed');
  });
});

describe('somebody else´s grow', () => {
  it('is not there as far as a stranger is concerned', async () => {
    const grow = await startAGrow();

    const refused = await stranger.client.get(`/v1/grows/${grow.id}`).expect(404);
    expect(refused.body.code).toBe('grow_not_found');

    await stranger.client.patch(`/v1/grows/${grow.id}`).send({ name: 'Mine now' }).expect(404);
    await stranger.client.delete(`/v1/grows/${grow.id}`).expect(404);
  });

  it('cannot be harvested, split or corrected by one either', async () => {
    const grow = await startAGrow();
    const phase = await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering' }).expect(201);

    await stranger.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 900 }).expect(404);
    await stranger.client.post(`/v1/grows/${grow.id}/splits`).send({ plantIds: [], stage: 'drying' }).expect(404);
    await stranger.client.patch(`/v1/grows/${grow.id}/phases/${phase.body.id}`).send({ stage: 'curing' }).expect(404);
    await stranger.client.delete(`/v1/grows/${grow.id}/phases/${phase.body.id}`).expect(404);
    await stranger.client.patch(`/v1/grows/${grow.id}/placements/${grow.placements[0].id}`).send({ spaceId: null }).expect(404);
    await stranger.client.delete(`/v1/grows/${grow.id}/placements/${grow.placements[0].id}`).expect(404);

    // And none of it happened: the refusal is the guard's, before the handler.
    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body).toMatchObject({ endedAt: null, summary: { stage: 'flowering' } });
  });

  it('is not in the list either', async () => {
    await startAGrow();
    const listed = await stranger.client.get('/v1/grows').expect(200);

    expect(listed.body.items).toEqual([]);
  });
});

describe('ending a grow', () => {
  it('stops the day counter where it stopped', async () => {
    const grow = await startAGrow();
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering' }).expect(201);

    const endedAt = new Date().toISOString();
    const ended = await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt }).expect(200);

    expect(ended.body.endedAt).toBe(endedAt);
    expect(ended.body.summary.dayNumber).toBe(1);
  });

  /** A grow started ten days ago and ended yesterday, which is what every write below is tried against. */
  const anEndedGrow = async () => {
    const startedAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const endedAt = new Date(Date.now() - 86_400_000).toISOString();
    const grow = await startAGrow({ startedAt });
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'flowering', startedAt }).expect(201);
    await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt }).expect(200);

    const plants = await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200);
    return { grow, endedAt, plantIds: plants.body.items.map((plant: { id: string }) => plant.id) as string[] };
  };

  it('takes nothing that happens after it ended', async () => {
    const { grow, plantIds } = await anEndedGrow();

    const writes = [
      owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'drying' }),
      owner.client.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: null }),
      owner.client.post(`/v1/grows/${grow.id}/splits`).send({ plantIds: [plantIds[0]], stage: 'drying' }),
      owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 100 }),
      owner.client.post('/v1/reminders').send({ subject: { type: 'grow', id: grow.id }, kind: 'water', label: 'Water', everyDays: 1, onceAt: null }),
    ];

    for (const refused of await Promise.all(writes)) {
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('grow_ended');
    }

    const read = await owner.client.get(`/v1/grows/${grow.id}`).expect(200);
    expect(read.body.phases).toHaveLength(1);
    expect(read.body.placements.filter((placement: { endedAt: string | null }) => placement.endedAt === null)).toHaveLength(1);
  });

  it('still takes a repair dated inside it, and a move repaired in stays inside it too', async () => {
    const { grow, endedAt } = await anEndedGrow();
    const before = new Date(Date.parse(endedAt) - 3 * 86_400_000).toISOString();

    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'drying', startedAt: before }).expect(201);
    const moved = await owner.client.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: null, startedAt: before }).expect(201);

    expect(moved.body.endedAt).toBe(endedAt);
  });

  /**
   * An ended grow can be reopened (Chris, 2026-11-14): it runs on where it stood. One whose place was removed with
   * it - "Ort entfernen" with "Grow beenden" - stood in a place nobody can open any more, and runs on at no fixed place.
   */
  it('reopens where it stood, and at no fixed place where its place was removed with it', async () => {
    const { grow, endedAt } = await anEndedGrow();
    const reopened = (await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt: null }).expect(200)).body;
    expect(reopened.endedAt).toBeNull();
    expect(reopened.placements.filter((placement: { endedAt: string | null }) => placement.endedAt === null)).toMatchObject([{ spaceId: tent }]);

    const place = (
      await owner.client
        .post('/v1/spaces')
        .send({ kind: 'tent', name: unique('Removed with its grow') })
        .expect(201)
    ).body.id;
    const gone = await startAGrow({ spaceId: place, startedAt: new Date(Date.now() - 5 * 86_400_000).toISOString() });
    await owner.client.patch(`/v1/grows/${gone.id}`).send({ endedAt }).expect(200);
    await owner.client.delete(`/v1/spaces/${place}`).expect(204);

    const open = (await owner.client.patch(`/v1/grows/${gone.id}`).send({ endedAt: null }).expect(200)).body.placements.filter(
      (placement: { endedAt: string | null }) => placement.endedAt === null,
    );
    expect(open).toEqual([expect.objectContaining({ spaceId: null, startedAt: endedAt, plantIds: null })]);
    // Running again, it takes what happens to it.
    await owner.client.post(`/v1/grows/${gone.id}/placements`).send({ spaceId: tent }).expect(201);
  });

  it('cannot end before it began, nor start or end in the future', async () => {
    const grow = await startAGrow({ startedAt: new Date(Date.now() - 5 * 86_400_000).toISOString() });
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const inFiveDays = new Date(Date.now() + 5 * 86_400_000).toISOString();

    const backwards = await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt: tenDaysAgo }).expect(422);
    expect(backwards.body.code).toBe('grow_ends_before_it_starts');

    const early = await owner.client.patch(`/v1/grows/${grow.id}`).send({ startedAt: inFiveDays }).expect(400);
    expect(early.body.code).toBe('started_in_the_future');

    const late = await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt: inFiveDays }).expect(400);
    expect(late.body.code).toBe('ended_in_the_future');
  });

  it('can be reopened, and then goes on taking what happens to it', async () => {
    const { grow } = await anEndedGrow();

    await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt: null }).expect(200);
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'drying' }).expect(201);
  });

  // Ended by its last harvest and reopened, a grow has nothing left to cut: it is ended by hand, as the harvest sheet offers.
  it('ends again by hand once reopened after its last harvest', async () => {
    const grow = await startAGrow({ startedAt: new Date(Date.now() - 10 * 86_400_000).toISOString() });
    await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 100 }).expect(201);
    expect((await owner.client.get(`/v1/grows/${grow.id}`).expect(200)).body.endedAt).not.toBeNull();

    await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt: null }).expect(200);
    const endedAt = new Date().toISOString();
    const ended = (await owner.client.patch(`/v1/grows/${grow.id}`).send({ endedAt }).expect(200)).body;
    expect(ended.endedAt).toBe(endedAt);
    await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({}).expect(409);
  });

  it('takes its plants with it when it is deleted', async () => {
    const grow = await startAGrow();
    await owner.client.delete(`/v1/grows/${grow.id}`).expect(204);

    await owner.client.get(`/v1/grows/${grow.id}`).expect(404);
  });

  it('leaves nothing of an ended grow in sight once it is deleted', async () => {
    const grow = await startAGrow({ startedAt: new Date(Date.now() - 10 * 86_400_000).toISOString() });
    const picture = (
      await owner.client.post('/v1/media').field('kind', 'photo').field('growId', grow.id).attach('file', A_PICTURE, 'note.png').expect(201)
    ).body;
    await owner.client
      .post('/v1/entries')
      .send({ growId: grow.id, kind: 'photo', mediaIds: [picture.id], values: { kind: 'photo' } })
      .expect(201);
    await owner.client.post(`/v1/grows/${grow.id}/harvests`).send({ wetWeightG: 100 }).expect(201);
    const follower = await createAccount();
    await owner.client.patch(`/v1/grows/${grow.id}`).send({ visibility: 'public' }).expect(200);
    await follower.client.put(`/v1/follows/${grow.id}`).expect(200);

    await owner.client.delete(`/v1/grows/${grow.id}`).expect(204);

    const timeline = (await owner.client.get(`/v1/spaces/${tent}/timeline?range=7d`).expect(200)).body;
    expect(timeline.events.filter((event: { growId: string | null }) => event.growId === grow.id)).toEqual([]);
    // The lists drop what they cannot read, so the rows themselves are asked for.
    expect(await rowsIn('entries', { growId: grow.id })).toEqual([]);
    expect(await rowsIn('media', { id: picture.id })).toEqual([]);
    expect(await rowsIn('follows', { growId: grow.id })).toEqual([]);
    await owner.client.delete(`/v1/grows/${grow.id}`).expect(404);
  });
});
