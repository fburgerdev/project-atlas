// Render only choices returned by the authenticated adoption preview.
export function lyraAdoptionChoices(container, choices, choose) {
  const prompt = document.createElement('p');
  prompt.textContent = 'The two Lyra libraries differ. Which device holds the library to keep using?';
  container.replaceChildren(prompt);
  for (const { device, snapshot } of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Use ' + device + ' library';
    button.onclick = () => choose({ device, snapshot });
    container.append(button);
  }
}
