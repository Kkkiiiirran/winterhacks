import type { ComponentType } from "react";
import { HandHeartIcon, HomeHeartIcon, HeartIcon } from "./icons";
import type { AccountRole } from "./auth";

export type Role = "board" | "coordinator" | "shelter" | "volunteer";

const roleCards: Array<{
  id: AccountRole;
  title: string;
  description: string;
  action: string;
  icon: ComponentType<{ size?: number }>;
}> = [
  {
    id: "shelter",
    title: "Shelter",
    description:
      "Record donated items when they arrive at a collection point and keep the stock count accurate. Post what the shelter needs, change the quantity, and mark a need urgent. Confirm pickups and returns, see delivery drop codes, and follow shelter activity.",
    action: "Shelter",
    icon: HomeHeartIcon,
  },
  {
    id: "volunteer",
    title: "Volunteer",
    description:
      "Choose a suggested run and reserve the donated items for pickup. Carry them to the shelter, update the trip as you go, and enter the shelter’s delivery code when you arrive.",
    action: "Volunteer",
    icon: HandHeartIcon,
  },
];

const polaroids = [
  {
    src: "/polaroids/delivery-doorway.jpg",
    alt: "A smiling volunteer handing a crate of blankets and toiletries to a smiling shelter worker at the door",
    hindi: "आज Donazon से हमारे आश्रय में कंबल, साबुन और रोज़ का सामान पहुँचा। स्वयंसेवक खुद दरवाज़े तक लेकर आईं। हमें यह सामान बहुत ज़रूरी था। मैं बहुत खुश हूँ, और दिल से धन्यवाद कहना चाहती हूँ।",
  },
  {
    src: "/polaroids/delivery-handoff.jpg",
    alt: "A smiling volunteer handing a box of blankets, rice, and soap to smiling shelter residents",
    hindi: "हमें Donazon से कंबल, चावल और साबुन मिला। घर में राशन कम पड़ रहा था, और रात को ठंड भी लगती थी। अब बच्चों के पास ओढ़ने को कंबल है। यह मदद हमारे बहुत काम आई। धन्यवाद।",
  },
  {
    src: "/polaroids/delivery-received.jpg",
    alt: "Smiling volunteers and shelter staff holding donated jackets, rice, soap, blankets, and medicines",
    hindi: "आश्रय में जैकेट, चावल, साबुन और दवाइयाँ समय पर पहुँच गईं। हम सब मिलकर सामान संभाल रहे हैं, ताकि हर ज़रूरतमंद तक पहुँच सके। Donazon की टीम और स्वयंसेवकों का बहुत-बहुत धन्यवाद।",
  },
  {
    src: "/polaroids/delivery-together.jpg",
    alt: "A smiling community standing together after a donation drop-off, with boxes of blankets, rice, soap, and clothes",
    hindi: "आज पूरा परिवार और पड़ोस के लोग साथ खड़े हैं, क्योंकि Donazon से सामान आ गया है। बच्चों के कपड़े, कंबल और राशन देखकर सब मुस्कुरा रहे हैं। हमें यह मदद मिली, और हम बहुत खुश हैं। धन्यवाद।",
  },
];

export function HomeRoles({
  onChoose,
  accountRole,
}: {
  onChoose: (role: AccountRole) => void;
  accountRole?: AccountRole | null;
}) {
  const currentRole = accountRole === "coordinator" ? "shelter" : accountRole;
  return (
    <section className="home-roles" aria-labelledby="welcome-title">
      <div className="welcome-intro">
          <h1 id="welcome-title">Welcome to Donazon</h1>
          <p className="welcome-subtitle">
            Donazon connects people who give with shelters that are waiting for everyday essentials.
            Donated blankets, clothing, food, and supplies are matched with what each shelter has asked for.
            Volunteers carry those donations to the shelter, and everyone can follow the delivery along the way.
          </p>
          <p className="welcome-tagline">Kindness, delivered.</p>
          <p className="welcome-role-prompt">Choose your role to get started</p>
      </div>

      <div className="role-grid role-grid-two">
          {roleCards.map((card, index) => {
            const IconComponent = card.icon;
            const signedIn = currentRole === card.id;
            return (
              <button
                key={card.id}
                type="button"
                className={`role-card role-${card.id}`}
                style={{ animationDelay: `${120 + index * 90}ms` }}
                onClick={() => onChoose(card.id)}
              >
                <span className="role-icon">
                  <IconComponent size={34} />
                </span>
                <strong>{card.title}</strong>
                <span className="role-divider" />
                <span className="role-description">{card.description}</span>
                <span className="role-action">{signedIn ? `Open my ${card.title.toLowerCase()} desk` : card.action}</span>
              </button>
            );
          })}
      </div>
    </section>
  );
}

export function HomeMoments() {
  return (
        <section className="polaroid-section home-moments" aria-labelledby="polaroid-title">
          <h2 id="polaroid-title" className="sr-only">
            Kindness, delivered.
          </h2>
          <div className="kindness-reel" aria-hidden="true">
            <div className="kindness-reel-holes kindness-reel-holes-top" />
            <div className="kindness-reel-window">
              <div className="kindness-reel-track">
                {[0, 1].map((copy) => (
                  <div className="kindness-reel-group" key={copy}>
                    {Array.from({ length: 6 }, (_, index) => (
                      <span className="kindness-reel-item" key={`${copy}-${index}`}>
                        <HeartIcon size={18} />
                        Kindness, delivered.
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
            <div className="kindness-reel-holes kindness-reel-holes-bottom" />
          </div>
          <ul className="polaroid-row">
            {polaroids.map((photo, index) => (
              <li
                key={photo.src}
                className={`polaroid polaroid-${index + 1}`}
                style={{ animationDelay: `${450 + index * 140}ms` }}
              >
                <span className="polaroid-tape" aria-hidden="true" />
                <figure>
                  <img src={photo.src} alt={photo.alt} width={960} height={720} loading="eager" />
                  <figcaption>
                    <span className="caption-hi" lang="hi">
                      {photo.hindi}
                    </span>
                  </figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </section>
  );
}
