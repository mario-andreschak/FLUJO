# Use another computer

The **Machines** page links another FLUJO so you can send work there, use what it has, or copy selected setup.

## Link two computers

Open **Machines** on the other computer and choose **Add a machine → Invite another computer**. While there is only one computer, the same choices stand right on the page. Copy its invitation.

On this computer, open **Machines**, choose **Add a machine → Paste an invitation**, and paste it. Both computers show the same four words so you can check that the right pair is being linked.

A fresh FLUJO may first ask for **In the home network** so the other computer has an address it can reach. Windows may ask about the firewall; allow FLUJO on private networks. A guest network or phone hotspot may keep devices apart, in which case use Tailscale or a tunnel.

![The current Machines page](../../githubpages/assets/screens/machines.png)

## Decide what each computer may do

Open a machine, find **What it may do here**, and press **Change** to switch on or off:

- **See what it has**
- **Chat**
- **Use AI models** (agents included)
- **Use apps**
- **Change settings**
- **Run agents and teams**
- **Copy logins**
- **Open it in a browser**

The other machine decides the same things for this one. A connection does not silently grant every permission.

## Copy something once

Open the machine's "…" menu, choose **Copy to it**, and select the AI models, apps, agents, or settings to take over.

An AI model or app an agent needs goes along when it is missing there. Keys and passwords go only when both machines allow **Copy logins** and you choose to include them.

An agent with memory can be copied by hand with **Copy to it**. The copy has its own memory from then on.

## Keep selected setup in step

Choose **Keep up to date there** for ordinary AI models, apps, agents, and settings. A change here goes there a few seconds later.

- What was changed on the other computer stays.
- When both copies changed, FLUJO does not replace the other one.
- Deleting something here does not delete it there.
- If the other computer is away, changes wait and FLUJO tries again by itself.
- Agents with memory are not kept in step automatically. Each has its own memory; copy one by hand when you need another copy.

Keys and passwords are a separate choice. If **With keys and passwords** is off, the other computer asks for its own.

## Send work there

Allowed AI models and agents from another machine appear in the choices here with that machine's name. A machine can also run teams and meetings when both sides allow it.

The work and its chat run on the chosen computer. Check its state, provider allowance, apps, and files there. A machine that sleeps or loses its network may pause work until it returns.

## Open the other FLUJO

When the other computer allows **Open it in a browser**, press **Open** on the machine page. Its FLUJO opens in a new window through the signed machine link.

## Rented machines

**Add a machine → Rent one in the cloud** can prepare a machine through supported Docker, Modal, RunPod, or Fly setup. The page shows the provider's sizes, power choices, and cost hints. Provider accounts, prices, and availability still belong to that provider.

Read the power description before long work. A sleeping machine can stop in the middle of a job; an always-on machine can keep costing money.

Take Fly.io or RunPod for a machine that has to stay on while your own computer is off. Modal ends every machine after 24 hours, and only the computer that rented it starts it again.

For implementation and protocol details, see the [engineering contract](../engineering/fleet-design.md).
